import { BENCHMARK } from "./config";
import type { Bar } from "./types";

/**
 * Trend, momentum and risk per ticker, computed in code from daily closes (dividend adjusted),
 * so the brain judges measured facts instead of guessing them from a price and a headline.
 * Every figure is a percentage rounded to one decimal; null when the history is too short.
 */
export interface TickerSignals {
  symbol: string;
  bars: number;
  return1mPct: number | null;
  return3mPct: number | null;
  return6mPct: number | null;
  return12mPct: number | null;
  /** 12-month return leaving out the last month: the classic momentum measure. */
  momentum12_1Pct: number | null;
  /** 1 is the strongest momentum12_1 of the universe (6-month return where the year is missing). */
  momentumRank: number | null;
  vsSma50Pct: number | null;
  vsSma200Pct: number | null;
  /** up: above both averages and the 50-day above the 200-day; down: the opposite; else mixed. */
  trend: "up" | "down" | "mixed" | null;
  /** Annualised volatility of the last 20 daily returns. */
  volatility20dPct: number | null;
  /** How far below the highest close of the last year. */
  belowYearHighPct: number | null;
  /** Return relative to the benchmark over 3 and 6 months, in percentage points. */
  vsBenchmark3mPts: number | null;
  vsBenchmark6mPts: number | null;
}

export interface MarketRegime {
  /** The benchmark above its 200-day average: the market's long trend is up. */
  benchmarkAboveSma200: boolean | null;
  /** 50-day average above the 200-day. */
  benchmarkSma50AboveSma200: boolean | null;
  summary: string;
}

const MONTH = 21;
const r1 = (x: number) => Math.round(x * 10) / 10;

function ret(closes: number[], back: number, skip = 0): number | null {
  const end = closes.length - 1 - skip;
  const start = closes.length - 1 - back;
  if (start < 0 || end <= start) return null;
  return (closes[end]! / closes[start]! - 1) * 100;
}

function sma(closes: number[], n: number): number | null {
  if (closes.length < n) return null;
  return closes.slice(-n).reduce((a, b) => a + b, 0) / n;
}

function volatility(closes: number[], n: number): number | null {
  if (closes.length < n + 1) return null;
  const rs = closes.slice(-(n + 1)).slice(1).map((c, i) => Math.log(c / closes[closes.length - n - 1 + i]!));
  const mean = rs.reduce((a, b) => a + b, 0) / n;
  const variance = rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  return Math.sqrt(variance * 252) * 100;
}

const round = (x: number | null) => (x === null ? null : r1(x));

function signalsOf(symbol: string, bars: Bar[]): TickerSignals {
  const closes = bars.map((b) => b.close);
  const last = closes.at(-1);
  const s50 = sma(closes, 50);
  const s200 = sma(closes, 200);
  const vs = (avg: number | null) => (avg === null || last === undefined ? null : (last / avg - 1) * 100);
  let trend: TickerSignals["trend"] = null;
  if (last !== undefined && s50 !== null && s200 !== null) {
    if (last > s50 && last > s200 && s50 > s200) trend = "up";
    else if (last < s50 && last < s200 && s50 < s200) trend = "down";
    else trend = "mixed";
  }
  const year = closes.slice(-252);
  return {
    symbol,
    bars: closes.length,
    return1mPct: round(ret(closes, MONTH)),
    return3mPct: round(ret(closes, 3 * MONTH)),
    return6mPct: round(ret(closes, 6 * MONTH)),
    return12mPct: round(ret(closes, 12 * MONTH)),
    momentum12_1Pct: round(ret(closes, 12 * MONTH, MONTH)),
    momentumRank: null,
    vsSma50Pct: round(vs(s50)),
    vsSma200Pct: round(vs(s200)),
    trend,
    volatility20dPct: round(volatility(closes, 20)),
    belowYearHighPct: last === undefined || !year.length ? null : r1((1 - last / Math.max(...year)) * 100),
    vsBenchmark3mPts: null,
    vsBenchmark6mPts: null,
  };
}

export function computeSignals(bars: Record<string, Bar[]>, universe: readonly string[]): { tickers: TickerSignals[]; regime: MarketRegime } {
  const tickers = universe.map((sym) => signalsOf(sym, bars[sym] ?? []));
  const bench = tickers.find((t) => t.symbol === BENCHMARK);
  for (const t of tickers) {
    const rel = (a: number | null, b: number | null | undefined) => (a === null || b == null ? null : r1(a - b));
    t.vsBenchmark3mPts = rel(t.return3mPct, bench?.return3mPct);
    t.vsBenchmark6mPts = rel(t.return6mPct, bench?.return6mPct);
  }
  const score = (t: TickerSignals) => t.momentum12_1Pct ?? t.return6mPct;
  [...tickers]
    .filter((t) => score(t) !== null)
    .sort((a, b) => score(b)! - score(a)!)
    .forEach((t, i) => (t.momentumRank = i + 1));

  const benchBars = bars[BENCHMARK] ?? [];
  const closes = benchBars.map((b) => b.close);
  const s50 = sma(closes, 50);
  const s200 = sma(closes, 200);
  const last = closes.at(-1);
  const above = last === undefined || s200 === null ? null : last > s200;
  const cross = s50 === null || s200 === null ? null : s50 > s200;
  const summary =
    above === null
      ? `not enough ${BENCHMARK} history for a regime`
      : above && cross
        ? `${BENCHMARK} in a long uptrend (above its 200-day average, 50-day above 200-day)`
        : !above && cross === false
          ? `${BENCHMARK} in a long downtrend (below its 200-day average, 50-day below 200-day)`
          : `${BENCHMARK} trend mixed (${above ? "above" : "below"} its 200-day average, 50-day ${cross ? "above" : "below"} 200-day)`;
  return { tickers, regime: { benchmarkAboveSma200: above, benchmarkSma50AboveSma200: cross, summary } };
}
