import { DATA_BASE_URL, NEWS_BASE_URL, PAPER_BASE_URL } from "../config";
import { zonedNow } from "../slots";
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

const TIMEOUT_MS = 15_000;
/** How long a cancel may take to become final before the run gives up on it. */
const CANCEL_WAIT_MS = 15_000;
const FINAL = new Set(["filled", "canceled", "expired", "rejected", "replaced", "done_for_day", "stopped", "suspended"]);

export class AlpacaBroker implements Broker {
  constructor(private keyId: string, private secretKey: string) {
    if (!keyId || !secretKey) throw new Error("Alpaca keys missing in secrets.ts");
  }

  private async call(base: string, path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
    let res: Response;
    try {
      res = await fetch(base + path, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "APCA-API-KEY-ID": this.keyId,
          "APCA-API-SECRET-KEY": this.secretKey,
          "Content-Type": "application/json",
        },
      });
    } catch (e) {
      // Only the path and the error name: never the request, which carries the keys.
      throw new Error(`Alpaca ${init.method ?? "GET"} ${path}: network error (${(e as Error).name})`);
    }
    const text = await res.text();
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, body };
  }

  private async get(path: string, base = PAPER_BASE_URL): Promise<any> {
    const r = await this.call(base, path);
    if (r.status >= 400) throw new Error(`Alpaca GET ${path}: HTTP ${r.status} ${brief(r.body)}`);
    return r.body;
  }

  async getAccount(): Promise<Account> {
    const a = await this.get("/account");
    return {
      equity: +a.equity,
      cash: +a.cash,
      buyingPower: +a.buying_power,
      lastEquity: +a.last_equity,
      status: a.status,
    };
  }

  async getPositions(): Promise<Position[]> {
    const ps: any[] = await this.get("/positions");
    return ps.map((p) => ({
      symbol: p.symbol,
      qty: +p.qty,
      avgEntryPrice: +p.avg_entry_price,
      currentPrice: +p.current_price,
      marketValue: +p.market_value,
    }));
  }

  async getOrders(since: Date): Promise<BrokerOrder[]> {
    const q = new URLSearchParams({ status: "all", after: since.toISOString(), limit: "500", direction: "desc" });
    const os: any[] = await this.get(`/orders?${q}`);
    return os.map(toOrder);
  }

  async getOpenOrders(): Promise<BrokerOrder[]> {
    const os: any[] = await this.get(`/orders?${new URLSearchParams({ status: "open", limit: "500" })}`);
    return os.map(toOrder);
  }

  async getClock(): Promise<Clock> {
    const c = await this.get("/clock");
    return { isOpen: !!c.is_open, timestamp: c.timestamp, nextOpen: c.next_open, nextClose: c.next_close };
  }

  async getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null> {
    const path = `/orders:by_client_order_id?client_order_id=${encodeURIComponent(clientOrderId)}`;
    const r = await this.call(PAPER_BASE_URL, path);
    if (r.status === 404) return null;
    if (r.status >= 400) throw new Error(`Alpaca GET order ${clientOrderId}: HTTP ${r.status} ${brief(r.body)}`);
    return toOrder(r.body);
  }

  async submitOrder(req: OrderRequest): Promise<BrokerOrder> {
    const r = await this.call(PAPER_BASE_URL, "/orders", {
      method: "POST",
      body: JSON.stringify({
        symbol: req.symbol,
        qty: String(req.qty),
        side: req.side,
        client_order_id: req.clientOrderId,
        ...(req.stopPrice === undefined
          ? { type: "market", time_in_force: "day" }
          : { type: "stop", time_in_force: "gtc", stop_price: req.stopPrice.toFixed(2) }),
      }),
    });
    return accepted(r, req.clientOrderId);
  }

  async replaceStop(order: BrokerOrder, change: { qty: number; stopPrice: number; clientOrderId: string }): Promise<BrokerOrder> {
    const r = await this.call(PAPER_BASE_URL, `/orders/${order.id}`, {
      method: "PATCH",
      body: JSON.stringify({ qty: String(change.qty), stop_price: change.stopPrice.toFixed(2), client_order_id: change.clientOrderId }),
    });
    return accepted(r, change.clientOrderId);
  }

  async cancelOrder(order: BrokerOrder): Promise<BrokerOrder> {
    const r = await this.call(PAPER_BASE_URL, `/orders/${order.id}`, { method: "DELETE" });
    // 422 means it can no longer be cancelled (it filled meanwhile): the poll below says so.
    if (r.status >= 400 && r.status !== 422) throw new Error(`Alpaca could not cancel ${order.clientOrderId}: HTTP ${r.status} ${brief(r.body)}`);
    // Cancelling is asynchronous: the shares stay held until Alpaca reports a final status.
    const deadline = Date.now() + CANCEL_WAIT_MS;
    for (;;) {
      const now = toOrder(await this.get(`/orders/${order.id}`));
      if (FINAL.has(now.status)) return now;
      if (Date.now() > deadline) throw new Error(`Alpaca cancel of ${order.clientOrderId} still ${now.status} after ${CANCEL_WAIT_MS / 1000}s`);
      await Bun.sleep(500);
    }
  }

  async getLatestPrices(symbols: string[]): Promise<Record<string, number>> {
    if (!symbols.length) return {};
    const q = new URLSearchParams({ symbols: symbols.join(","), feed: "iex" });
    const body = await this.get(`/stocks/trades/latest?${q}`, DATA_BASE_URL);
    const out: Record<string, number> = {};
    for (const [sym, t] of Object.entries<any>(body?.trades ?? {})) out[sym] = +t.p;
    return out;
  }

  async getDailyBars(symbols: string[], days: number): Promise<Record<string, Bar[]>> {
    if (!symbols.length) return {};
    const now = new Date();
    // Twice the trading days in calendar days covers weekends and holidays. The consolidated (SIP)
    // feed is free when the request ends at least 15 minutes ago.
    const params = {
      symbols: symbols.join(","),
      timeframe: "1Day",
      start: new Date(now.getTime() - (days * 2 + 10) * 86400_000).toISOString(),
      end: new Date(now.getTime() - 20 * 60_000).toISOString(),
      feed: "sip",
      // Splits and dividends: returns are total returns, and the ATR is a fraction of the close anyway.
      adjustment: "all",
      limit: "10000",
    };
    const today = zonedNow(now, "America/New_York").date;
    const out: Record<string, Bar[]> = {};
    let page: string | undefined;
    do {
      const q = new URLSearchParams(page ? { ...params, page_token: page } : params);
      const body = await this.get(`/stocks/bars?${q}`, DATA_BASE_URL);
      for (const [sym, bars] of Object.entries<any[]>(body?.bars ?? {})) {
        for (const b of bars) {
          const date = String(b.t).slice(0, 10);
          // Today's bar is still forming: its range would understate the day.
          if (date < today) (out[sym] ??= []).push({ date, high: +b.h, low: +b.l, close: +b.c });
        }
      }
      page = body?.next_page_token ?? undefined;
    } while (page);
    for (const bars of Object.values(out)) bars.sort((a, b) => (a.date < b.date ? -1 : 1));
    return out;
  }

  async getEquityHistory(start: string): Promise<EquityPoint[]> {
    const q = new URLSearchParams({ timeframe: "1D", start: `${start}T00:00:00-05:00`, intraday_reporting: "market_hours" });
    const body = await this.get(`/account/portfolio/history?${q}`);
    const stamps: number[] = body?.timestamp ?? [];
    const equity: (number | null)[] = body?.equity ?? [];
    const out: EquityPoint[] = [];
    stamps.forEach((t, i) => {
      const e = equity[i];
      // Daily stamps are midnight New York of the trading day.
      if (e != null && +e > 0) out.push({ date: zonedNow(new Date(t * 1000), "America/New_York").date, equity: +e });
    });
    return out;
  }

  async getNews(symbols: string[], since: Date, limit: number): Promise<NewsItem[]> {
    const q = new URLSearchParams({
      symbols: symbols.join(","),
      start: since.toISOString(),
      sort: "desc",
      limit: String(Math.min(limit, 50)), // the API's page maximum
      include_content: "false",
    });
    const body = await this.get(`/news?${q}`, NEWS_BASE_URL);
    return (body?.news ?? []).map((n: any) => ({
      createdAt: n.created_at,
      symbols: n.symbols ?? [],
      headline: String(n.headline ?? ""),
      summary: String(n.summary ?? ""),
      source: String(n.source ?? ""),
    }));
  }
}

function accepted(r: { status: number; body: any }, clientOrderId: string): BrokerOrder {
  if (r.status === 422 && /client_order_id/i.test(brief(r.body))) {
    throw new DuplicateOrderError(`Alpaca already has an order with id ${clientOrderId}`);
  }
  if (r.status >= 400) throw new Error(`Alpaca rejected ${clientOrderId}: HTTP ${r.status} ${brief(r.body)}`);
  return toOrder(r.body);
}

function toOrder(o: any): BrokerOrder {
  return {
    id: o.id,
    clientOrderId: o.client_order_id,
    symbol: o.symbol,
    side: o.side,
    qty: +o.qty,
    filledQty: +(o.filled_qty ?? 0),
    filledAvgPrice: o.filled_avg_price == null ? null : +o.filled_avg_price,
    status: o.status,
    submittedAt: o.submitted_at,
    type: o.type ?? o.order_type ?? "market",
    stopPrice: o.stop_price == null ? null : +o.stop_price,
  };
}

function brief(body: unknown): string {
  const s = typeof body === "string" ? body : JSON.stringify(body);
  return (s ?? "").slice(0, 200);
}
