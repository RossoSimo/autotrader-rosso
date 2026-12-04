import { BENCHMARK, BENCHMARK_START } from "./config";
import { zonedNow } from "./slots";
import type { Bar, Broker, EquityPoint } from "./types";

export interface BenchmarkPoint {
  date: string;
  /** The account's equity at the close of that day (or now, for the last point). */
  equity: number;
  /** What the same starting money would be worth held in the benchmark, dividends included. */
  benchmark: number;
}

export interface Benchmark {
  symbol: string;
  /** The first day that counts (config BENCHMARK_START). */
  start: string;
  /** The close both lines start from: the trading day before `start`, when it is known. */
  baseDate: string;
  baseEquity: number;
  points: BenchmarkPoint[];
  /** Fractions: 0.012 is +1.2%. */
  botReturn: number;
  benchmarkReturn: number;
  /** botReturn minus benchmarkReturn. */
  excess: number;
  botMaxDrawdown: number;
  benchmarkMaxDrawdown: number;
}

function maxDrawdown(values: number[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.max(worst, 1 - v / peak);
  }
  return worst;
}

/** The last close on or before `date`. */
function closeOn(bars: Bar[], date: string): number | undefined {
  let found: number | undefined;
  for (const b of bars) {
    if (b.date > date) break;
    found = b.close;
  }
  return found;
}

/**
 * The account against buying the benchmark with the same money on the start date and holding it.
 * Both lines start at the account's equity at the close before `start`. Returns null when the
 * history does not reach the start date yet, or the benchmark has no price for the base day.
 */
export function computeBenchmark(o: {
  symbol: string;
  start: string;
  /** Daily account equity, oldest first. */
  history: EquityPoint[];
  /** Daily bars of the benchmark, oldest first, total return (dividend adjusted). */
  bars: Bar[];
  /** The live account and benchmark price, so the last point is today and not yesterday's close. */
  now?: { date: string; equity: number; price: number };
}): Benchmark | null {
  const history = o.history.filter((p) => p.equity > 0);
  const before = history.filter((p) => p.date < o.start).at(-1);
  const base = before ?? history.find((p) => p.date >= o.start);
  if (!base) return null;
  const basePrice = closeOn(o.bars, base.date);
  if (!basePrice) return null;

  const points: BenchmarkPoint[] = [];
  const add = (date: string, equity: number, price: number | undefined) => {
    if (price === undefined) return;
    const p = { date, equity, benchmark: (base.equity * price) / basePrice };
    if (points.at(-1)?.date === date) points[points.length - 1] = p;
    else points.push(p);
  };
  add(base.date, base.equity, basePrice);
  for (const h of history) if (h.date > base.date) add(h.date, h.equity, closeOn(o.bars, h.date));
  // The latest bar the broker serves is yesterday's: today's point uses the live price.
  if (o.now && o.now.date >= (points.at(-1)?.date ?? "")) add(o.now.date, o.now.equity, o.now.price);

  const last = points.at(-1)!;
  const botReturn = last.equity / base.equity - 1;
  const benchmarkReturn = last.benchmark / base.equity - 1;
  return {
    symbol: o.symbol,
    start: o.start,
    baseDate: base.date,
    baseEquity: base.equity,
    points,
    botReturn,
    benchmarkReturn,
    excess: botReturn - benchmarkReturn,
    botMaxDrawdown: maxDrawdown(points.map((p) => p.equity)),
    benchmarkMaxDrawdown: maxDrawdown(points.map((p) => p.benchmark)),
  };
}

const signedPct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`;

/** One line for the report and the prompt. */
export function describeBenchmark(b: Benchmark): string {
  const pts = (b.excess * 100).toFixed(2);
  return (
    `since ${b.start}: account ${signedPct(b.botReturn)}, ${b.symbol} buy-and-hold ${signedPct(b.benchmarkReturn)}, ` +
    `${b.excess >= 0 ? "ahead by" : "behind by"} ${pts.replace("-", "")} points`
  );
}

/** Reads both lines from the broker. The account's live equity and price make the last point. */
export async function loadBenchmark(
  broker: Broker,
  now: Date,
  live: { equity: number; price?: number },
): Promise<Benchmark | null> {
  // Ten calendar days before the start reach the close before it, over a weekend and a holiday.
  const from = new Date(Date.parse(`${BENCHMARK_START}T12:00:00Z`) - 10 * 86400_000).toISOString().slice(0, 10);
  const days = Math.ceil((now.getTime() - Date.parse(`${from}T00:00:00Z`)) / 86400_000) + 5;
  const [history, bars] = await Promise.all([broker.getEquityHistory(from), broker.getDailyBars([BENCHMARK], days)]);
  const today = zonedNow(now, "America/New_York").date;
  const price = live.price;
  return computeBenchmark({
    symbol: BENCHMARK,
    start: BENCHMARK_START,
    history,
    bars: bars[BENCHMARK] ?? [],
    now: price ? { date: today, equity: live.equity, price } : undefined,
  });
}
