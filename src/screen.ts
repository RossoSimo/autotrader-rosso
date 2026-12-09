import { SHORTLIST_SIZE, sectorOf, type Sector } from "./config";
import type { TickerSignals } from "./signals";

/** One compact line per ticker: what the brain sees of the whole universe. */
export interface UniverseRow {
  symbol: string;
  sector: Sector;
  momentumRank: number | null;
  trend: TickerSignals["trend"];
  return1mPct: number | null;
  vsSma200Pct: number | null;
  volatility20dPct: number | null;
  price: number | null;
}

export interface ShortlistEntry {
  symbol: string;
  score: number | null;
  why: "top score" | "held" | "top score, held";
}

const DOWN_TREND_PENALTY = 0.25;
const round2 = (x: number) => Math.round(x * 100) / 100;
const bySymbol = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 0 = worst, 1 = best among the tickers that have the figure; ties share the middle; a lone ticker gets 1. */
function percentileRanks(values: Map<string, number>): Map<string, number> {
  const all = [...values.values()];
  const out = new Map<string, number>();
  for (const [symbol, v] of values) {
    if (all.length === 1) {
      out.set(symbol, 1);
      continue;
    }
    const lower = all.filter((x) => x < v).length;
    const equalOthers = all.filter((x) => x === v).length - 1;
    out.set(symbol, (lower + 0.5 * equalOthers) / (all.length - 1));
  }
  return out;
}

function figure(tickers: TickerSignals[], pick: (t: TickerSignals) => number | null): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tickers) {
    const v = pick(t);
    if (v !== null) m.set(t.symbol, v);
  }
  return m;
}

/** Turns the signals into one row per ticker and a shortlist (best scores plus everything held) for the brain. */
export function screen(
  tickers: TickerSignals[],
  prices: Record<string, number>,
  held: string[],
): { rows: UniverseRow[]; shortlist: ShortlistEntry[] } {
  const rank = [
    percentileRanks(figure(tickers, (t) => t.momentum12_1Pct)),
    percentileRanks(figure(tickers, (t) => t.vsBenchmark3mPts)),
  ];
  const scores = new Map<string, number>();
  for (const t of tickers) {
    const parts = rank.map((r) => r.get(t.symbol)).filter((x): x is number => x !== undefined);
    if (parts.length === 0) continue;
    const mean = parts.reduce((a, b) => a + b, 0) / parts.length;
    scores.set(t.symbol, round2(mean - (t.trend === "down" ? DOWN_TREND_PENALTY : 0)));
  }

  const known = new Set(tickers.map((t) => t.symbol));
  const rows: UniverseRow[] = tickers.map((t) => ({
    symbol: t.symbol,
    sector: sectorOf(t.symbol),
    momentumRank: t.momentumRank,
    trend: t.trend,
    return1mPct: t.return1mPct,
    vsSma200Pct: t.vsSma200Pct,
    volatility20dPct: t.volatility20dPct,
    price: prices[t.symbol] ?? null,
  }));
  for (const symbol of held) {
    if (known.has(symbol)) continue;
    known.add(symbol);
    rows.push({
      symbol, sector: sectorOf(symbol), momentumRank: null, trend: null,
      return1mPct: null, vsSma200Pct: null, volatility20dPct: null, price: prices[symbol] ?? null,
    });
  }
  rows.sort((a, b) =>
    a.momentumRank === b.momentumRank ? bySymbol(a.symbol, b.symbol)
      : a.momentumRank === null ? 1 : b.momentumRank === null ? -1 : a.momentumRank - b.momentumRank);

  const heldSet = new Set(held);
  const top = [...scores].sort((a, b) => b[1] - a[1] || bySymbol(a[0], b[0])).slice(0, SHORTLIST_SIZE);
  const shortlist: ShortlistEntry[] = top.map(([symbol, score]) => ({
    symbol, score, why: heldSet.has(symbol) ? "top score, held" : "top score",
  }));
  const listed = new Set(top.map(([s]) => s));
  for (const symbol of [...heldSet].sort(bySymbol)) {
    if (!listed.has(symbol)) shortlist.push({ symbol, score: scores.get(symbol) ?? null, why: "held" });
  }
  return { rows, shortlist };
}
