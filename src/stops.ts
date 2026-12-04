import { BENCHMARK, BENCHMARK_STOP, STOP_ATR_DAYS, STOP_ATR_MULT, STOP_FALLBACK, STOP_MAX, STOP_MIN } from "./config";
import type { Bar, BrokerOrder, Position } from "./types";

export interface StopDistance {
  /** Fraction below the reference price (the higher of cost and last price), e.g. 0.045. */
  distance: number;
  /** Plain English, for the log, the baton and the brain: the distance and where it came from. */
  basis: string;
}

export interface StopPlan {
  symbol: string;
  qty: number;
  stopPrice: number;
  basis: string;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const cents = (x: number) => Math.round(x * 100) / 100;

/** Average true range over the last `days` bars; null without days + 1 bars (each range needs the previous close). */
export function averageTrueRange(bars: Bar[], days = STOP_ATR_DAYS): number | null {
  if (bars.length < days + 1) return null;
  const recent = bars.slice(-(days + 1));
  let sum = 0;
  for (let i = 1; i < recent.length; i++) {
    const { high, low } = recent[i]!;
    const prevClose = recent[i - 1]!.close;
    sum += Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
  }
  return sum / days;
}

export function stopDistance(bars: Bar[] | undefined): StopDistance {
  const atr = bars ? averageTrueRange(bars) : null;
  const last = bars?.at(-1)?.close;
  if (atr === null || !last) {
    return { distance: STOP_FALLBACK, basis: `${pct(STOP_FALLBACK)} (fallback: not enough daily bars)` };
  }
  const raw = (STOP_ATR_MULT * atr) / last;
  const distance = Math.min(STOP_MAX, Math.max(STOP_MIN, raw));
  const clamp = distance !== raw ? `, held to the ${pct(STOP_MIN)}-${pct(STOP_MAX)} band` : "";
  return { distance, basis: `${pct(distance)} (${STOP_ATR_MULT} x ${STOP_ATR_DAYS}-day ATR of ${pct(atr / last)}${clamp})` };
}

/** The benchmark gets a fixed, wide backstop; every other ticker a stop from its own volatility. */
export function stopDistanceFor(symbol: string, bars: Bar[] | undefined): StopDistance {
  if (symbol === BENCHMARK) return { distance: BENCHMARK_STOP, basis: `${pct(BENCHMARK_STOP)} (fixed backstop for the benchmark)` };
  return stopDistance(bars);
}

export function isWorkingStop(o: BrokerOrder): boolean {
  return o.type === "stop" && o.side === "sell" && o.stopPrice !== null;
}

/**
 * The stop each position should have: its distance below the higher of the cost and the last
 * price, so it trails a winner up and locks part of the gain. It is never lower than a stop
 * already working at the broker: volatility changes every day, and a stop that drifts down is no stop at all.
 */
export function planStops(positions: Position[], openOrders: BrokerOrder[], distances: Record<string, StopDistance>): StopPlan[] {
  return positions
    .filter((p) => p.qty > 0 && p.avgEntryPrice > 0)
    .map((p) => {
      const d = distances[p.symbol] ?? stopDistanceFor(p.symbol, undefined);
      const reference = Math.max(p.avgEntryPrice, p.currentPrice || 0);
      const fromEntry = cents(reference * (1 - d.distance));
      const working = openOrders.filter((o) => o.symbol === p.symbol && isWorkingStop(o)).map((o) => o.stopPrice!);
      const highest = Math.max(fromEntry, ...working);
      const planned = `${d.basis} below ${reference > p.avgEntryPrice ? "the last price" : "cost"}`;
      const basis = highest > fromEntry ? `kept at the working stop, above ${planned}` : planned;
      return { symbol: p.symbol, qty: p.qty, stopPrice: highest, basis };
    });
}
