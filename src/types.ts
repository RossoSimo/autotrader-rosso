import type { SlotName } from "./config";

export type Side = "buy" | "sell";

export interface Account {
  equity: number;
  cash: number;
  buyingPower: number;
  lastEquity: number;
  status: string;
}

export interface Position {
  symbol: string;
  qty: number;
  avgEntryPrice: number;
  currentPrice: number;
  marketValue: number;
}

export interface BrokerOrder {
  id: string;
  clientOrderId: string;
  symbol: string;
  side: Side;
  qty: number;
  filledQty: number;
  filledAvgPrice: number | null;
  status: string;
  submittedAt: string;
  type: string;
  stopPrice: number | null;
}

export interface NewsItem {
  createdAt: string;
  symbols: string[];
  headline: string;
  summary: string;
  source: string;
}

export interface Bar {
  date: string; // YYYY-MM-DD, New York trading day
  high: number;
  low: number;
  close: number;
}

/** The account's equity at the close of a trading day. */
export interface EquityPoint {
  date: string; // YYYY-MM-DD, New York trading day
  equity: number;
}

export interface Clock {
  isOpen: boolean;
  timestamp: string;
  nextOpen: string;
  nextClose: string;
}

export interface OrderRequest {
  symbol: string;
  side: Side;
  qty: number;
  clientOrderId: string;
  /** Omitted means a market day order; a stop is a good-till-cancelled sell held at the broker. */
  stopPrice?: number;
}

/** Thrown when the broker refuses a client_order_id it has already seen. */
export class DuplicateOrderError extends Error {}

export interface Broker {
  getAccount(): Promise<Account>;
  getPositions(): Promise<Position[]>;
  getOrders(since: Date): Promise<BrokerOrder[]>;
  /** Every order still working, however old: stops are good-till-cancelled and outlive the 48h window. */
  getOpenOrders(): Promise<BrokerOrder[]>;
  getClock(): Promise<Clock>;
  getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null>;
  submitOrder(req: OrderRequest): Promise<BrokerOrder>;
  /** Changes a working stop in place, so the position is never left without one. */
  replaceStop(order: BrokerOrder, change: { qty: number; stopPrice: number; clientOrderId: string }): Promise<BrokerOrder>;
  /** Resolves once the broker reports a final status: "canceled", or "filled" if the stop fired first. */
  cancelOrder(order: BrokerOrder): Promise<BrokerOrder>;
  getLatestPrices(symbols: string[]): Promise<Record<string, number>>;
  /** Completed daily bars only, oldest first. */
  getDailyBars(symbols: string[], days: number): Promise<Record<string, Bar[]>>;
  /** The account's daily closing equity from `start` (YYYY-MM-DD) on, oldest first. */
  getEquityHistory(start: string): Promise<EquityPoint[]>;
  /** Headlines on any of `symbols` published since `since`, newest first. */
  getNews(symbols: string[], since: Date, limit: number): Promise<NewsItem[]>;
}

export type Confidence = "low" | "medium" | "high";

/** The thesis behind a discretionary order, kept so later runs can score it against the benchmark. */
export interface Thesis {
  /** How many trading days the bet needs to play out. */
  horizonDays?: number;
  /** What would prove it wrong. */
  invalidation?: string;
  confidence?: Confidence;
}

export interface ProposedOrder extends Thesis {
  symbol: string;
  side: Side;
  qty: number;
  why: string;
}

export interface Decision {
  orders: ProposedOrder[];
  reasoning: string;
  planNext: string;
  /**
   * Share of equity (0-100) to keep in cash. Cash above it is swept into the benchmark at a buy run.
   * Undefined (no decision, or an old answer) means no sweep.
   */
  cashTargetPct?: number;
  cashWhy?: string;
}

export interface Brain {
  decide(prompt: string): Promise<Decision>;
}

export interface Notifier {
  /** Must never throw: returns false if the message did not go through. */
  send(text: string): Promise<boolean>;
}

export interface Slot {
  date: string; // YYYY-MM-DD, Rome
  time: string; // HH:MM slot label (usual Rome time; see SLOTS for when it really fires)
  name: SlotName;
  runId: string; // YYYY-MM-DD-HHMM
}

export interface BatonOrder extends Thesis {
  clientOrderId: string;
  symbol: string;
  side: Side;
  qty: number;
  why: string;
  outcome: string;
  /** Latest price when the order was decided; with Baton.benchmarkPrice it scores the decision later. */
  price?: number;
  /** Sent by the program's own rules (stop loss, cash sweep), not by the brain. */
  forced?: boolean;
}

export interface Baton {
  version: 1;
  runId: string;
  slotName: SlotName;
  finishedAt: string;
  summary: string;
  reasoning: string;
  planNext: string;
  ordersSubmitted: BatonOrder[];
  ordersRejected: { symbol: string; side: string; qty: number; reason: string }[];
  /** Missing in batons written before stops were held at Alpaca. */
  stops?: BatonStop[];
  alerts: string[];
  /** The benchmark's latest price at this run. */
  benchmarkPrice?: number;
  cashTargetPct?: number;
  cashWhy?: string;
  account: { equity: number; cash: number; dayPnl: number; positions: string[] };
}

export interface BatonStop {
  symbol: string;
  qty: number;
  stopPrice: number;
  /** How far below the entry, and where the distance came from. */
  basis: string;
  outcome: string;
}
