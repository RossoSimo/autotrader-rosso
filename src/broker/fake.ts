import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  DuplicateOrderError,
  type Account,
  type Bar,
  type Broker,
  type BrokerOrder,
  type Clock,
  type EquityPoint,
  type NewsItem,
  type OrderRequest,
  type Position,
} from "../types";

export interface FakeState {
  cash: number;
  lastEquity: number;
  marketOpen: boolean;
  prices: Record<string, number>;
  positions: Record<string, { qty: number; avgEntryPrice: number }>;
  orders: BrokerOrder[];
  /** Daily bars for the stop distance; without them every stop uses the fallback. */
  bars?: Record<string, Bar[]>;
  news?: NewsItem[];
  /** Daily closing equity, for the benchmark comparison. */
  equityHistory?: EquityPoint[];
}

const OPEN = new Set(["new", "accepted", "pending_new", "partially_filled"]);

export const DEFAULT_FAKE_STATE: FakeState = {
  cash: 100_000,
  lastEquity: 100_000,
  marketOpen: true,
  prices: { SPY: 500, QQQ: 430, IWM: 210, AAPL: 220, MSFT: 420, NVDA: 120, GLD: 230, TLT: 95, TSLA: 250, XYZ: 10 },
  positions: {},
  orders: [],
};

/**
 * Same interface as Alpaca, persisted to a JSON file so state survives across processes.
 * Fills market orders instantly. Stops hold their shares, like at Alpaca, and fire whenever
 * the state is read with the price at or below them, as if they had fired between runs.
 */
export class FakeBroker implements Broker {
  constructor(private file: string, seed: Partial<FakeState> = {}) {
    if (!existsSync(file)) this.save({ ...structuredClone(DEFAULT_FAKE_STATE), ...seed });
  }

  load(): FakeState {
    const s: FakeState = JSON.parse(readFileSync(this.file, "utf8"));
    for (const o of s.orders) {
      o.type ??= "market";
      o.stopPrice ??= null;
    }
    let fired = false;
    for (const o of s.orders) {
      const price = s.prices[o.symbol];
      if (o.type !== "stop" || !OPEN.has(o.status) || price === undefined || price > o.stopPrice!) continue;
      const pos = s.positions[o.symbol];
      const qty = Math.min(o.qty, pos?.qty ?? 0);
      o.status = qty ? "filled" : "canceled";
      o.filledQty = qty;
      o.filledAvgPrice = qty ? price : null;
      if (pos && qty) {
        pos.qty -= qty;
        s.cash += qty * price;
        if (!pos.qty) delete s.positions[o.symbol];
      }
      fired = true;
    }
    if (fired) this.save(s);
    return s;
  }

  /** Shares not already held by a working stop. */
  private available(s: FakeState, symbol: string, except?: string): number {
    const held = s.orders
      .filter((o) => o.symbol === symbol && o.type === "stop" && OPEN.has(o.status) && o.id !== except)
      .reduce((n, o) => n + o.qty, 0);
    return (s.positions[symbol]?.qty ?? 0) - held;
  }

  private record(s: FakeState, o: Omit<BrokerOrder, "id" | "submittedAt">): BrokerOrder {
    const order: BrokerOrder = { ...o, id: crypto.randomUUID(), submittedAt: new Date().toISOString() };
    s.orders.push(order);
    this.save(s);
    return order;
  }

  private assertNewId(s: FakeState, id: string) {
    if (s.orders.some((o) => o.clientOrderId === id)) throw new DuplicateOrderError(`fake broker already has an order with id ${id}`);
  }

  save(s: FakeState) {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, this.file);
  }

  private equity(s: FakeState): number {
    return s.cash + Object.entries(s.positions).reduce((sum, [sym, p]) => sum + p.qty * (s.prices[sym] ?? 0), 0);
  }

  async getAccount(): Promise<Account> {
    const s = this.load();
    const equity = this.equity(s);
    return { equity, cash: s.cash, buyingPower: s.cash, lastEquity: s.lastEquity, status: "ACTIVE" };
  }

  async getPositions(): Promise<Position[]> {
    const s = this.load();
    return Object.entries(s.positions).map(([symbol, p]) => {
      const currentPrice = s.prices[symbol] ?? p.avgEntryPrice;
      return { symbol, qty: p.qty, avgEntryPrice: p.avgEntryPrice, currentPrice, marketValue: p.qty * currentPrice };
    });
  }

  async getOrders(since: Date): Promise<BrokerOrder[]> {
    return this.load().orders.filter((o) => new Date(o.submittedAt) >= since);
  }

  async getOpenOrders(): Promise<BrokerOrder[]> {
    return this.load().orders.filter((o) => OPEN.has(o.status));
  }

  async getClock(): Promise<Clock> {
    const s = this.load();
    const now = new Date().toISOString();
    return { isOpen: s.marketOpen, timestamp: now, nextOpen: now, nextClose: now };
  }

  async getOrderByClientId(id: string): Promise<BrokerOrder | null> {
    return this.load().orders.find((o) => o.clientOrderId === id) ?? null;
  }

  async submitOrder(req: OrderRequest): Promise<BrokerOrder> {
    const s = this.load();
    this.assertNewId(s, req.clientOrderId);
    const price = s.prices[req.symbol];
    if (price === undefined) throw new Error(`fake broker: unknown symbol ${req.symbol}`);
    if (req.stopPrice !== undefined) {
      if (req.side !== "sell") throw new Error("fake broker: only sell stops are supported");
      if (req.qty > this.available(s, req.symbol)) throw new Error("fake broker: insufficient qty available for the stop");
      if (req.stopPrice >= price) throw new Error("fake broker: stop price must be below the current price");
      return this.record(s, {
        clientOrderId: req.clientOrderId, symbol: req.symbol, side: "sell", qty: req.qty,
        filledQty: 0, filledAvgPrice: null, status: "new", type: "stop", stopPrice: req.stopPrice,
      });
    }
    const pos = s.positions[req.symbol] ?? { qty: 0, avgEntryPrice: 0 };
    if (req.side === "buy") {
      if (req.qty * price > s.cash) throw new Error("fake broker: insufficient buying power");
      pos.avgEntryPrice = (pos.qty * pos.avgEntryPrice + req.qty * price) / (pos.qty + req.qty);
      pos.qty += req.qty;
      s.cash -= req.qty * price;
    } else {
      if (req.qty > pos.qty) throw new Error("fake broker: cannot sell more than held");
      if (req.qty > this.available(s, req.symbol)) throw new Error("fake broker: insufficient qty available (held by a working stop)");
      pos.qty -= req.qty;
      s.cash += req.qty * price;
    }
    if (pos.qty > 0) s.positions[req.symbol] = pos;
    else delete s.positions[req.symbol];
    return this.record(s, {
      clientOrderId: req.clientOrderId, symbol: req.symbol, side: req.side, qty: req.qty,
      filledQty: req.qty, filledAvgPrice: price, status: "filled", type: "market", stopPrice: null,
    });
  }

  async replaceStop(order: BrokerOrder, change: { qty: number; stopPrice: number; clientOrderId: string }): Promise<BrokerOrder> {
    const s = this.load();
    const old = s.orders.find((o) => o.id === order.id);
    if (!old || !OPEN.has(old.status)) throw new Error(`fake broker: order ${order.clientOrderId} is not open`);
    this.assertNewId(s, change.clientOrderId);
    if (change.qty > this.available(s, old.symbol, old.id)) throw new Error("fake broker: insufficient qty available for the stop");
    old.status = "replaced";
    return this.record(s, { ...old, clientOrderId: change.clientOrderId, qty: change.qty, stopPrice: change.stopPrice });
  }

  async cancelOrder(order: BrokerOrder): Promise<BrokerOrder> {
    const s = this.load();
    const o = s.orders.find((x) => x.id === order.id);
    if (!o) throw new Error(`fake broker: unknown order ${order.clientOrderId}`);
    if (OPEN.has(o.status)) o.status = "canceled";
    this.save(s);
    return o;
  }

  async getLatestPrices(symbols: string[]): Promise<Record<string, number>> {
    const s = this.load();
    return Object.fromEntries(symbols.filter((x) => x in s.prices).map((x) => [x, s.prices[x]!]));
  }

  async getDailyBars(symbols: string[]): Promise<Record<string, Bar[]>> {
    const bars = this.load().bars ?? {};
    return Object.fromEntries(symbols.filter((x) => x in bars).map((x) => [x, bars[x]!]));
  }

  async getEquityHistory(start: string): Promise<EquityPoint[]> {
    return (this.load().equityHistory ?? []).filter((p) => p.date >= start);
  }

  async getNews(symbols: string[], since: Date, limit: number): Promise<NewsItem[]> {
    return (this.load().news ?? [])
      .filter((n) => new Date(n.createdAt) >= since && n.symbols.some((s) => symbols.includes(s)))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit);
  }
}
