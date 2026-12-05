import { expect, test } from "bun:test";
import { UNIVERSE, UNIVERSE_TABLE, sectorOf } from "../src/config";
import { screen } from "../src/screen";
import type { TickerSignals } from "../src/signals";

test("the universe has 69 unique tickers, each with a sector", () => {
  expect(UNIVERSE).toHaveLength(69);
  expect(new Set(UNIVERSE).size).toBe(69);
  for (const t of UNIVERSE_TABLE) expect(t.symbol).toMatch(/^[A-Z]{1,5}$/); // no BRK.B-style dots
  expect(sectorOf("XLK")).toBe("technology");
  expect(sectorOf("NVDA")).toBe("technology");
  expect(sectorOf("SPY")).toBe("broad");
  expect(sectorOf("GLD")).toBe("gold");
  expect(sectorOf("ZZZZ")).toBe("other");
});
test("the original nine are still in the universe", () => {
  for (const s of ["SPY", "QQQ", "IWM", "AAPL", "MSFT", "NVDA", "GLD", "TLT", "TSLA"]) expect(UNIVERSE).toContain(s);
});

function sig(symbol: string, overrides: Partial<TickerSignals> = {}): TickerSignals {
  return {
    symbol, bars: 300, return1mPct: null, return3mPct: null, return6mPct: null, return12mPct: null,
    momentum12_1Pct: null, momentumRank: null, vsSma50Pct: null, vsSma200Pct: null, trend: null,
    volatility20dPct: null, belowYearHighPct: null, vsBenchmark3mPts: null, vsBenchmark6mPts: null,
    ...overrides,
  };
}

test("the shortlist is the top 15 by score plus every held ticker", () => {
  const tickers = Array.from({ length: 20 }, (_, i) =>
    sig(`T${String(i).padStart(2, "0")}`, { momentum12_1Pct: i, vsBenchmark3mPts: i, momentumRank: 20 - i }));
  const { shortlist } = screen(tickers, {}, ["T00", "ZZZZ"]);
  expect(shortlist).toHaveLength(17);
  expect(shortlist[0]!.symbol).toBe("T19");
  expect(shortlist[0]!.why).toBe("top score");
  expect(shortlist.find((e) => e.symbol === "T00")).toEqual({ symbol: "T00", score: 0, why: "held" });
  expect(shortlist.find((e) => e.symbol === "ZZZZ")).toEqual({ symbol: "ZZZZ", score: null, why: "held" });
});
test("a top-score ticker that is also held says so", () => {
  const tickers = [sig("AAA", { momentum12_1Pct: 5 }), sig("BBB", { momentum12_1Pct: 1 })];
  const { shortlist } = screen(tickers, {}, ["AAA"]);
  expect(shortlist).toEqual([
    { symbol: "AAA", score: 1, why: "top score, held" },
    { symbol: "BBB", score: 0, why: "top score" },
  ]);
});
test("a down trend costs a quarter of the score", () => {
  const f = { momentum12_1Pct: 10, vsBenchmark3mPts: 2 };
  const { shortlist } = screen([sig("AAA", f), sig("BBB", { ...f, trend: "down" })], {}, []);
  const a = shortlist.find((e) => e.symbol === "AAA")!.score!;
  const b = shortlist.find((e) => e.symbol === "BBB")!.score!;
  expect(a - b).toBeCloseTo(0.25, 10);
});
test("a ticker with no figures gets a row but no place on merit", () => {
  const { rows, shortlist } = screen([sig("AAA", { momentum12_1Pct: 3 }), sig("NONE")], {}, []);
  expect(rows.find((r) => r.symbol === "NONE")!.momentumRank).toBeNull();
  expect(shortlist.map((e) => e.symbol)).toEqual(["AAA"]);
  expect(screen([sig("NONE")], {}, ["NONE"]).shortlist).toEqual([{ symbol: "NONE", score: null, why: "held" }]);
});
test("rows carry the latest price, or null when there is none", () => {
  const { rows } = screen([sig("AAA"), sig("BBB")], { AAA: 12.5 }, []);
  expect(rows.find((r) => r.symbol === "AAA")!.price).toBe(12.5);
  expect(rows.find((r) => r.symbol === "BBB")!.price).toBeNull();
});
test("rows are sorted by momentum rank, unknown ranks last", () => {
  const { rows } = screen(
    [sig("CCC"), sig("BBB", { momentumRank: 2 }), sig("AAA", { momentumRank: 1 }), sig("DDD")], {}, ["XLK"]);
  expect(rows.map((r) => r.symbol)).toEqual(["AAA", "BBB", "CCC", "DDD", "XLK"]);
  expect(rows.find((r) => r.symbol === "XLK")!.sector).toBe("technology");
});
