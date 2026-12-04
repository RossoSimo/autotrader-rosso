import {
  BENCHMARK, BUY_SLOTS, CASH_BUFFER, MAX_DAILY_LOSS, MAX_RISK_PER_TRADE, MAX_TICKERS, MAX_TRADES_PER_DAY, maxWeightOf,
  STOP_FALLBACK, SWEEP_MIN, UNIVERSE, type SlotName,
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
  /** The brain's cash target, 0-100; undefined means no cash sweep this run. */
  cashTargetPct?: number;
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
  /** Why the cash sweep did not run, when it had cash to invest. */
  notes: string[];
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
    return { admitted, rejected, tradingAllowed: false, notes: [] };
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
  const buySlot = BUY_SLOTS.includes(input.slotName);
  const notes: string[] = [];
  const heldTickers = () => {
    const fullyClosed = new Set(
      admitted.filter((a) => a.side === "sell" && a.qty >= (pos.get(a.symbol)?.qty ?? 0)).map((a) => a.symbol),
    );
    return new Set([
      ...[...pos.keys()].filter((s) => !fullyClosed.has(s)),
      ...open.filter((x) => x.side === "buy").map((x) => x.symbol),
      ...admitted.filter((a) => a.side === "buy").map((a) => a.symbol),
    ]);
  };
  const exposureOf = (sym: string, price: number) => (pos.get(sym)?.marketValue ?? 0) + pendingQty(sym, "buy") * price;

  // Sells first, so a ticker being closed frees its slot before buys are counted.
  const ordered = [...input.proposed].sort((a, b) => (a.side === b.side ? 0 : a.side === "sell" ? -1 : 1));
  let cashLeft =
    account.cash -
    open.filter((o) => o.side === "buy").reduce((s, o) => s + (o.qty - o.filledQty) * (priceOf(o.symbol) ?? 0), 0);

  for (let o of ordered) {
    if (!(UNIVERSE as readonly string[]).includes(o.symbol)) {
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

    // Sells always go through these three: they only reduce risk.
    if (!buySlot) {
      reject(o, `buys are accepted only at the ${BUY_SLOTS.join(" and ")} run; this run may only sell`);
      continue;
    }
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
    // Buying the benchmark is a move towards the neutral position, not a bet: no risk-per-trade limit.
    const distance = input.distances[o.symbol] ?? STOP_FALLBACK;
    const maxQty = o.symbol === BENCHMARK ? Infinity : Math.floor((MAX_RISK_PER_TRADE * account.equity) / (price * distance));
    if (maxQty < 1) {
      reject(o, `risk per trade: one ${o.symbol} share would lose more than ${pct(MAX_RISK_PER_TRADE)} of the account at its stop`);
      continue;
    }
    if (o.qty > maxQty) {
      o = {
        ...o,
        qty: maxQty,
        why: `${o.why} (trimmed by the cage from ${o.qty} to ${maxQty} shares: at its stop ${pct(distance)} below entry, ` +
          `a buy may lose at most ${pct(MAX_RISK_PER_TRADE)} of the account)`,
      };
    }
    const cost = o.qty * price;
    if (cost > cashLeft) {
      reject(o, `no leverage: costs ${usd(cost)} but only ${usd(Math.max(cashLeft, 0))} cash available`);
      continue;
    }
    const exposure = exposureOf(o.symbol, price) + cost;
    const cap = maxWeightOf(o.symbol);
    if (exposure > cap * account.equity) {
      reject(o, `${o.symbol} would be ${pct(exposure / account.equity)} of the account (max ${pct(cap)})`);
      continue;
    }
    const tickers = heldTickers();
    if (!tickers.has(o.symbol) && tickers.size >= MAX_TICKERS) {
      reject(o, `would hold more than ${MAX_TICKERS} tickers`);
      continue;
    }
    cashLeft -= cost;
    admitted.push({ ...o, forced: false });
  }

  // The cash sweep: idle cash is a bet against the index, so cash above the brain's target goes into it.
  const target = Math.max((input.cashTargetPct ?? 0) / 100, CASH_BUFFER);
  const excess = cashLeft - target * account.equity;
  if (buySlot && input.cashTargetPct !== undefined && excess >= SWEEP_MIN * account.equity) {
    const price = priceOf(BENCHMARK);
    const skip = (why: string) => notes.push(`Cash sweep skipped (${usd(excess)} above the ${pct(target)} cash target): ${why}.`);
    const stopFired = input.recentOrders.some((o) => o.symbol === BENCHMARK && isSellStop(o) && o.filledQty > 0);
    if (buysHalted) skip("the daily loss limit stops new buys today");
    else if (stopped.has(BENCHMARK)) skip(`${BENCHMARK} is under stop loss`);
    else if (stopFired) skip(`the ${BENCHMARK} stop fired in the last 48 hours; the brain decides when to go back in`);
    else if (admitted.some((a) => a.symbol === BENCHMARK)) skip(`this run already trades ${BENCHMARK}; the sweep waits for the next buy run`);
    else if (!price || price <= 0) skip(`no price for ${BENCHMARK}`);
    else if (tradedToday + admitted.length >= MAX_TRADES_PER_DAY) skip(`the limit of ${MAX_TRADES_PER_DAY} orders a day is reached`);
    else if (!heldTickers().has(BENCHMARK) && heldTickers().size >= MAX_TICKERS) skip(`${MAX_TICKERS} tickers are already held`);
    else {
      const room = maxWeightOf(BENCHMARK) * account.equity - exposureOf(BENCHMARK, price);
      const qty = Math.floor(Math.min(excess, room) / price);
      if (qty >= 1) {
        admitted.push({
          symbol: BENCHMARK,
          side: "buy",
          qty,
          why:
            `Cash sweep: ${pct(cashLeft / account.equity)} of the account was cash against a ${pct(target)} target, ` +
            `so ${usd(qty * price)} goes into the benchmark (rule of the program, not a decision of the brain).`,
          forced: true,
        });
      }
    }
  }
  return { admitted, rejected, tradingAllowed: true, notes };
}

/** A sell stop, working or not: a filled one is a stop that fired. */
function isSellStop(o: BrokerOrder): boolean {
  return o.type === "stop" && o.side === "sell";
}
