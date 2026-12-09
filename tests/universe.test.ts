import { expect, test } from "bun:test";
import { SHORTLIST_SIZE, UNIVERSE, UNIVERSE_TABLE, sectorOf } from "../src/config";
import { buildPrompt, formatShortlist, formatUniverseTable, type PromptContext } from "../src/prompt";
import { screen } from "../src/screen";
import { makeSlot } from "../src/slots";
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

function promptCtx(held: string[], withScreen: boolean): PromptContext {
  // Every figure filled, one decimal and a minus sign now and then, as the real signals are.
  const tickers = UNIVERSE.map((s, i) =>
    sig(s, {
      momentum12_1Pct: i + 0.5, vsBenchmark3mPts: i - 12.3, momentumRank: UNIVERSE.length - i, trend: "up",
      return1mPct: -1.5 - i / 10, return3mPct: 12.3 + i / 10, return6mPct: -12.3 - i / 10, return12mPct: 45.6 + i / 10,
      vsSma50Pct: -3.4 - i / 10, vsSma200Pct: 10.2 + i / 10, volatility20dPct: 20.5 + i / 10, belowYearHighPct: 12.3 + i / 10,
      vsBenchmark6mPts: -5.6 - i / 10,
    }));
  const prices = Object.fromEntries([...UNIVERSE, "ZZZZ"].map((s, i) => [s, 1234.56 - i]));
  const positions = held.map((symbol) => ({ symbol, qty: 1, avgEntryPrice: 100, currentPrice: 123.45, marketValue: 123.45 }));
  const distances = Object.fromEntries([...UNIVERSE, "ZZZZ"].map((s) => [s, { basis: "stop 8% below price" }])) as any;
  return {
    slot: makeSlot("2026-09-24", "15:40"), now: new Date("2026-09-24T19:40:00Z"), baton: null, batonNote: "none", alerts: [],
    account: { equity: 100000, cash: 90000, dayPnl: 0, positions: [] } as any, positions, recentOrders: [],
    clock: { isOpen: true } as any, prices, distances, stopPlans: [], news: [],
    signals: { tickers, regime: { summary: "up" } as any },
    screened: withScreen ? screen(tickers, prices, held) : null,
  };
}

test("every universe ticker has a row; only shortlisted and held get full detail", () => {
  const c = promptCtx(["ZZZZ", UNIVERSE[0]!], true);
  const text = buildPrompt(c);
  const table = text.slice(text.indexOf("## universeTable"), text.indexOf("## shortlist")).split("\n");
  for (const s of UNIVERSE) expect(table.some((l) => l.startsWith(`${s} `))).toBe(true);
  const [header, ...lines] = text.slice(text.indexOf("## shortlist")).split("\n").slice(1).filter(Boolean);
  expect(header).toStartWith("columns: [");
  expect(lines).toHaveLength(c.screened!.shortlist.length);
  expect(lines.length).toBeGreaterThanOrEqual(SHORTLIST_SIZE);
  const listed = new Set(c.screened!.shortlist.map((e) => e.symbol));
  const outside = UNIVERSE.find((s) => !listed.has(s))!;
  expect(lines.some((l) => l.startsWith(`["${outside}",`))).toBe(false);
  const zzzz = JSON.parse(lines.find((l) => l.startsWith('["ZZZZ",'))!);
  const columns = JSON.parse(header!.slice("columns: ".length)) as string[];
  const at = (row: unknown[], col: string) => row[columns.indexOf(col)];
  expect(at(zzzz, "stopDistanceForNewBuys")).toBe("stop 8% below price");
  expect(at(zzzz, "momentum12_1Pct")).toBeNull(); // ZZZZ has no signals
  const first = JSON.parse(lines[0]!);
  expect(first).toHaveLength(columns.length);
  expect(at(first, "why")).toBe("top score");
  expect(at(first, "momentum12_1Pct")).toBe(68.5);
  expect(at(first, "price")).toBe(1166.56);
});

test("the new sections stay under 12,000 characters for 69 tickers and 23 shortlisted", () => {
  const top = new Set(UNIVERSE.slice(-SHORTLIST_SIZE));
  const held = UNIVERSE.filter((s) => !top.has(s)).slice(0, 8);
  const c = promptCtx(held, true);
  expect(c.screened!.shortlist).toHaveLength(23);
  expect(formatUniverseTable(c.screened!.rows).length + formatShortlist(c).length).toBeLessThan(12_000);
});

test("without daily bars the prompt still builds and says the whole universe is allowed", () => {
  const text = buildPrompt(promptCtx(["SPY"], false));
  expect(text).toContain("unavailable this run (no daily bars); every ticker in the universe is still allowed: " + UNIVERSE.join(" "));
  expect(text).toContain("held tickers only");
  expect(text).toContain('{"symbol":"SPY","why":"held","price":1234.56,"stopDistanceForNewBuys":"stop 8% below price"}');
});

test("the rules state the sector cap and that the shortlist is not a limit", () => {
  const text = buildPrompt(promptCtx([], true));
  expect(text).toContain("35% per sector");
  expect(text).toContain("It is not a limit");
});
