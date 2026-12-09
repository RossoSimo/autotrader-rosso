import {
  MAX_DAILY_LOSS, MAX_RISK_PER_TRADE, MAX_SECTOR_WEIGHT, MAX_TICKERS, MAX_TRADES_PER_DAY, MAX_WEIGHT, STOP_FALLBACK, UNIVERSE,
  sectorOf, type Sector, type SlotName,
} from "./config";
import { isWorkingStop } from "./stops";
import type { Account, BrokerOrder, Position, ProposedOrder } from "./types";

export interface CageInput {
  proposed: ProposedOrder[];
  /** `YYYY-MM-DD-HHMM`: its date is the day the trade count is kept for. */
  runId: string;
  slotName: SlotName;
  marketOpen: boolean;
  account: Account;
  positions: Position[];
  recentOrders: BrokerOrder[];
  prices: Record<string, number>;
  /** The stop price each held ticker should have (see planStops). */
  stops: Record<string, number>;
  /** Stop distance below entry a new buy of each ticker would get (fraction, see stopDistance). */
  distances: Record<string, number>;
}

export interface AdmittedOrder extends ProposedOrder {
  forced: boolean;
}

export interface Rejection {
  order: ProposedOrder;
  reason: string;
}

export interface CageResult {
  admitted: AdmittedOrder[];
  rejected: Rejection[];
  /** False at the briefing and with the market closed: nothing may be sent, stops included. */
  tradingAllowed: boolean;
}

const TERMINAL = new Set(["filled", "canceled", "expired", "rejected", "replaced", "done_for_day", "stopped", "suspended"]);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const usd = (x: number) => `$${x.toFixed(2)}`;

export function stopLossTriggered(p: Position, stopPrice: number | undefined): boolean {
  return p.qty > 0 && stopPrice !== undefined && p.currentPrice <= stopPrice;
}

/** The model proposes, the code disposes. Pure function: same input, same verdict. */
export function applyCage(input: CageInput): CageResult {
  const { account, positions, prices } = input;
  const admitted: AdmittedOrder[] = [];
  const rejected: Rejection[] = [];
  const reject = (order: ProposedOrder, reason: string) => rejected.push({ order, reason });

  const pos = new Map(positions.filter((p) => p.qty > 0).map((p) => [p.symbol, p]));
  // A working stop is protection, not a pending sale: the run cancels it before any sell.
  const open = input.recentOrders.filter((o) => !TERMINAL.has(o.status) && !isWorkingStop(o));
  const pendingQty = (sym: string, side: string) =>
    open.filter((o) => o.symbol === sym && o.side === side).reduce((s, o) => s + o.qty - o.filledQty, 0);
  const priceOf = (sym: string) => prices[sym] ?? pos.get(sym)?.currentPrice;

  const forcedSells: AdmittedOrder[] = [...pos.values()].filter((p) => stopLossTriggered(p, input.stops[p.symbol])).map((p) => ({
    symbol: p.symbol,
    side: "sell" as const,
    qty: p.qty - pendingQty(p.symbol, "sell"),
    why:
      `Stop loss: ${usd(p.currentPrice)} is at or below the stop ${usd(input.stops[p.symbol]!)}, ` +
      `${pct(p.currentPrice / p.avgEntryPrice - 1)} from cost basis ${usd(p.avgEntryPrice)} (forced by the cage).`,
    forced: true,
  })).filter((o) => o.qty > 0);

  if (input.slotName === "briefing" || !input.marketOpen) {
    const reason = input.slotName === "briefing" ? "no orders during the briefing" : "market is closed";
    for (const o of input.proposed) reject(o, reason);
    for (const o of forcedSells) reject(o, `${reason}; stop loss will be retried at the next run`);
    return { admitted, rejected, tradingAllowed: false };
  }

  admitted.push(...forcedSells);

  const dayPnl = account.lastEquity > 0 ? account.equity / account.lastEquity - 1 : 0;
  const buysHalted = dayPnl <= -MAX_DAILY_LOSS;
  // Orders this run already sent (a relaunch) are not counted again: they are being resubmitted under the same id.
  const today = input.runId.slice(0, 10);
  const tradedToday = input.recentOrders.filter(
    (o) =>
      o.clientOrderId.startsWith(`${today}-`) &&
      !o.clientOrderId.startsWith(`${input.runId}-`) &&
      !isWorkingStop(o) &&
      !o.clientOrderId.endsWith("-stop") &&
      (o.filledQty > 0 || !TERMINAL.has(o.status)),
  ).length;

  const stopped = new Set(forcedSells.map((o) => o.symbol));

  // Sells first, so a ticker being closed frees its slot before buys are counted.
  const ordered = [...input.proposed].sort((a, b) => (a.side === b.side ? 0 : a.side === "sell" ? -1 : 1));
  let cashLeft =
    account.cash -
    open.filter((o) => o.side === "buy").reduce((s, o) => s + (o.qty - o.filledQty) * (priceOf(o.symbol) ?? 0), 0);

  /**
   * Market value of a sector at latest prices: held positions, less what sells admitted this run
   * take out, plus pending buys and buys admitted this run.
   */
  const sectorValue = (sector: Sector): number => {
    const inSector = (sym: string) => sectorOf(sym) === sector;
    const held = [...pos.values()].filter((p) => inSector(p.symbol)).reduce((s, p) => s + p.marketValue, 0);
    const sold = admitted.filter((a) => a.side === "sell" && inSector(a.symbol)).reduce((s, a) => {
      const p = pos.get(a.symbol);
      return s + (p && a.qty >= p.qty ? p.marketValue : a.qty * (priceOf(a.symbol) ?? 0));
    }, 0);
    const pending = open.filter((x) => x.side === "buy" && inSector(x.symbol))
      .reduce((s, x) => s + (x.qty - x.filledQty) * (priceOf(x.symbol) ?? 0), 0);
    const bought = admitted.filter((a) => a.side === "buy" && inSector(a.symbol))
      .reduce((s, a) => s + a.qty * (priceOf(a.symbol) ?? 0), 0);
    return held - sold + pending + bought;
  };
  for (let o of ordered) {
    // Each trim replaces the previous note: the why tells the rule that bit last.
    // A rejection reports the order as the brain proposed it, not as an earlier trim left it.
    const proposed = o;
    const trim = (qty: number, rule: string) => {
      o = { ...o, qty, why: `${proposed.why} (trimmed by the cage from ${proposed.qty} to ${qty} shares: ${rule})` };
    };
    // Buys must be in the universe; a held ticker can always be sold, so editing the list never traps a position.
    if (!UNIVERSE.includes(o.symbol) && !(o.side === "sell" && pos.has(o.symbol))) {
      reject(o, `${o.symbol} is not in the allowed universe`);
      continue;
    }
    if (!Number.isInteger(o.qty) || o.qty <= 0) {
      reject(o, `quantity ${o.qty} is not a positive whole number of shares`);
      continue;
    }
    if (stopped.has(o.symbol)) {
      if (o.side === "buy") reject(o, `${o.symbol} is under stop loss and is being sold`);
      // A model sell of a stopped ticker is superseded by the full forced sell: nothing to report.
      continue;
    }
    if (admitted.some((a) => a.symbol === o.symbol && a.side === o.side)) {
      reject(o, `duplicate ${o.side} of ${o.symbol} in the same run`);
      continue;
    }
    if (admitted.some((a) => a.symbol === o.symbol)) {
      reject(o, `conflicting buy and sell of ${o.symbol} in the same run`);
      continue;
    }

    if (o.side === "sell") {
      const sellable = (pos.get(o.symbol)?.qty ?? 0) - pendingQty(o.symbol, "sell");
      if (sellable <= 0) reject(o, `no ${o.symbol} position to sell (no shorts)`);
      else if (o.qty > sellable) reject(o, `would go short: only ${sellable} ${o.symbol} sellable`);
      else admitted.push({ ...o, forced: false });
      continue;
    }

    // Sells always go through these two: they only reduce risk.
    if (buysHalted) {
      reject(o, `daily loss limit: the account is ${pct(dayPnl)} today (limit -${pct(MAX_DAILY_LOSS)}), no new buys until tomorrow`);
      continue;
    }
    if (tradedToday + admitted.length >= MAX_TRADES_PER_DAY) {
      reject(o, `trade limit: already ${tradedToday + admitted.length} orders today (max ${MAX_TRADES_PER_DAY})`);
      continue;
    }

    const price = priceOf(o.symbol);
    if (!price || price <= 0) {
      reject(o, `no price available for ${o.symbol}`);
      continue;
    }
    const distance = input.distances[o.symbol] ?? STOP_FALLBACK;
    const maxQty = Math.floor((MAX_RISK_PER_TRADE * account.equity) / (price * distance));
    if (maxQty < 1) {
      reject(o, `risk per trade: one ${o.symbol} share would lose more than ${pct(MAX_RISK_PER_TRADE)} of the account at its stop`);
      continue;
    }
    if (o.qty > maxQty) {
      trim(maxQty, `at its stop ${pct(distance)} below entry, a buy may lose at most ${pct(MAX_RISK_PER_TRADE)} of the account`);
    }

    const tickerValue = (pos.get(o.symbol)?.marketValue ?? 0) + pendingQty(o.symbol, "buy") * price;
    const tickerQty = Math.floor((MAX_WEIGHT * account.equity - tickerValue) / price);
    if (tickerQty < 1) {
      reject(proposed, `${o.symbol} would be ${pct((tickerValue + o.qty * price) / account.equity)} of the account (max ${pct(MAX_WEIGHT)})`);
      continue;
    }
    if (o.qty > tickerQty) trim(tickerQty, `at most ${pct(MAX_WEIGHT)} of the account per ticker`);

    const sector = sectorOf(o.symbol);
    const inSector = sectorValue(sector);
    const sectorQty = Math.floor((MAX_SECTOR_WEIGHT * account.equity - inSector) / price);
    if (sectorQty < 1) {
      reject(proposed, `${sector} would be ${pct((inSector + o.qty * price) / account.equity)} of the account (max ${pct(MAX_SECTOR_WEIGHT)} per sector)`);
      continue;
    }
    if (o.qty > sectorQty) trim(sectorQty, `at most ${pct(MAX_SECTOR_WEIGHT)} of the account per sector`);

    const cost = o.qty * price;
    if (cost > cashLeft) {
      reject(proposed, `no leverage: costs ${usd(cost)} but only ${usd(Math.max(cashLeft, 0))} cash available`);
      continue;
    }
    const fullyClosed = new Set(
      admitted.filter((a) => a.side === "sell" && a.qty >= (pos.get(a.symbol)?.qty ?? 0)).map((a) => a.symbol),
    );
    const tickers = new Set([
      ...[...pos.keys()].filter((s) => !fullyClosed.has(s)),
      ...open.filter((x) => x.side === "buy").map((x) => x.symbol),
      ...admitted.filter((a) => a.side === "buy").map((a) => a.symbol),
    ]);
    if (!tickers.has(o.symbol) && tickers.size >= MAX_TICKERS) {
      reject(proposed, `would hold more than ${MAX_TICKERS} tickers`);
      continue;
    }
    cashLeft -= cost;
    admitted.push({ ...o, forced: false });
  }
  return { admitted, rejected, tradingAllowed: true };
}
