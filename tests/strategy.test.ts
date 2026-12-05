import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDecision } from "../src/brain/schema";
import { runOnce } from "../src/run";
import { buildScorecard } from "../src/scorecard";
import { computeSignals } from "../src/signals";
import { makeSlot } from "../src/slots";
import type { Bar, Decision } from "../src/types";
import { setup, trades } from "./helpers";

describe("a full run", () => {
  test("records the thesis and the prices, so the trade can be scored later", async () => {
    const answer: Decision = {
      orders: [{ symbol: "GLD", side: "buy", qty: 20, why: "Gold leads the universe on momentum.", horizonDays: 60, invalidation: "Falls below its 200-day average.", confidence: "medium" }],
      reasoning: "One trade.",
      planNext: "Check GLD.",
    };
    const t = setup({ answer });
    const r = await runOnce(makeSlot("2026-09-24", "15:40"), false, t.deps());
    if (r.status !== "done") throw new Error(r.status);
    expect(trades(t.broker).map((o) => `${o.side} ${o.qty} ${o.symbol}`)).toEqual(["buy 20 GLD"]);
    expect(r.baton.ordersSubmitted[0]).toMatchObject({ price: 230, horizonDays: 60, confidence: "medium", invalidation: "Falls below its 200-day average." });
    expect(r.baton.ordersSubmitted[0]!.forced).toBeUndefined();
    expect(r.baton.benchmarkPrice).toBe(500);
  });

  test("buys are accepted at every trading run, not only the opening", async () => {
    const t = setup();
    const r = await runOnce(makeSlot("2026-09-24", "18:30"), false, t.deps({ now: () => new Date("2026-09-24T16:31:00Z") }));
    if (r.status !== "done") throw new Error(r.status);
    expect(trades(t.broker).map((o) => o.symbol)).toEqual(["SPY", "GLD"]);
  });

  test("a stop-loss sale is marked forced and left out of the scorecard", async () => {
    const t = setup({
      seed: { cash: 90_000, positions: { QQQ: { qty: 20, avgEntryPrice: 500 } }, prices: { QQQ: 480, GLD: 230, SPY: 500 } },
      answer: { orders: [], reasoning: "Hold.", planNext: "Check." },
    });
    const r = await runOnce(makeSlot("2026-09-24", "15:40"), false, t.deps());
    if (r.status !== "done") throw new Error(r.status);
    expect(r.baton.ordersSubmitted[0]).toMatchObject({ symbol: "QQQ", side: "sell", forced: true });
    expect(buildScorecard(t.paths.historyDir, { QQQ: 470, SPY: 500 }, "SPY").decisions).toHaveLength(0);
  });
});

describe("signals", () => {
  const series = (n: number, f: (i: number) => number): Bar[] =>
    Array.from({ length: n }, (_, i) => {
      const c = f(i);
      return { date: `d${String(i).padStart(4, "0")}`, high: c, low: c, close: c };
    });

  test("trend, momentum, rank and regime from daily closes", () => {
    const bars = {
      SPY: series(260, (i) => 100 * 1.001 ** i), // steady rise
      QQQ: series(260, (i) => 100 * 1.002 ** i), // faster rise
      TLT: series(260, (i) => 100 * 0.999 ** i), // steady fall
      GLD: series(30, () => 100), // too short for most figures
    };
    const { tickers, regime } = computeSignals(bars, ["SPY", "QQQ", "TLT", "GLD"]);
    const by = Object.fromEntries(tickers.map((t) => [t.symbol, t]));
    expect(by.SPY!.trend).toBe("up");
    expect(by.TLT!.trend).toBe("down");
    expect(by.QQQ!.momentumRank).toBe(1);
    expect(by.SPY!.momentumRank).toBe(2);
    expect(by.TLT!.momentumRank).toBe(3);
    expect(by.GLD).toMatchObject({ return12mPct: null, trend: null, momentumRank: null });
    expect(by.SPY!.return1mPct).toBeCloseTo((1.001 ** 21 - 1) * 100, 1);
    expect(by.QQQ!.vsBenchmark3mPts!).toBeGreaterThan(0);
    expect(by.SPY!.volatility20dPct).toBe(0);
    expect(by.TLT!.belowYearHighPct!).toBeGreaterThan(20);
    expect(regime).toMatchObject({ benchmarkAboveSma200: true, benchmarkSma50AboveSma200: true });
    expect(regime.summary).toContain("long uptrend");
  });
});

describe("scorecard of the brain's own decisions", () => {
  test("each discretionary order is judged against the benchmark over the same days", () => {
    const t = setup();
    mkdirSync(t.paths.historyDir, { recursive: true });
    const baton = {
      version: 1, runId: "2026-09-20-1540", slotName: "opening", finishedAt: "x", summary: "s", reasoning: "r", planNext: "p",
      ordersRejected: [], alerts: [], account: { equity: 1, cash: 1, dayPnl: 0, positions: [] }, benchmarkPrice: 400,
      ordersSubmitted: [
        { clientOrderId: "a", symbol: "QQQ", side: "buy", qty: 1, why: "momentum", outcome: "submitted (filled)", price: 100, confidence: "high" },
        { clientOrderId: "b", symbol: "TLT", side: "sell", qty: 1, why: "trend down", outcome: "submitted (filled)", price: 100 },
        { clientOrderId: "c", symbol: "SPY", side: "sell", qty: 1, why: "stop loss", outcome: "submitted (filled)", price: 400, forced: true },
        { clientOrderId: "d", symbol: "AAPL", side: "buy", qty: 1, why: "never sent", outcome: "FAILED at broker", price: 100 },
      ],
    };
    writeFileSync(join(t.paths.historyDir, "2026-09-20-1540.json"), JSON.stringify(baton));
    // SPY +10%; QQQ +5% (bought: lagged by 5 points); TLT -10% (sold: right by 20 points).
    const card = buildScorecard(t.paths.historyDir, { SPY: 440, QQQ: 105, TLT: 90, AAPL: 200 }, "SPY");
    expect(card.decisions.map((d) => `${d.side} ${d.symbol} ${d.edgeVsBenchmarkPts}`)).toEqual(["buy QQQ -5", "sell TLT 20"]);
    expect(card).toMatchObject({ averageEdgePts: 7.5, beatBenchmark: 1 });
    expect(card.decisions[0]).toMatchObject({ confidence: "high", symbolMovePct: 5, benchmarkMovePct: 10 });
  });

  test("the prompt carries the objective, the universe table and the scorecard", async () => {
    let prompt = "";
    const flat = (n: number) => Array.from({ length: n }, (_, i) => ({ date: `d${String(i).padStart(4, "0")}`, high: 500, low: 500, close: 500 }));
    const t = setup({ seed: { bars: { SPY: flat(260), QQQ: flat(260) } } });
    const brain = { decide: async (p: string) => ((prompt = p), { orders: [], reasoning: "Hold.", planNext: "Check." }) };
    await runOnce(makeSlot("2026-09-24", "15:40"), false, t.deps({ brain }));
    expect(prompt).toContain("You are an active trader. Your goal is to beat SPY");
    expect(prompt).toContain("## universeTable");
    expect(prompt).toContain("symbol sector momentumRank trend");
    const state = JSON.parse(prompt.slice(prompt.indexOf("{"), prompt.indexOf("\n\n## universeTable")));
    expect(state).not.toHaveProperty("latestPrices");
    expect(state).not.toHaveProperty("signals");
    expect(state).toHaveProperty("marketRegime");
    expect(prompt).toContain('"yourPastDecisions": "none scored yet"');
    expect(prompt).toContain("invalidation");
  });
});

describe("the decision's new fields", () => {
  test("the thesis is kept when valid and dropped when odd", () => {
    const d = parseDecision({
      orders: [
        { symbol: "qqq", side: "buy", qty: 1, why: "x", horizonDays: 40, invalidation: "breaks trend", confidence: "high" },
        { symbol: "GLD", side: "buy", qty: 1, why: "y", horizonDays: -3, confidence: "sure" },
      ],
      reasoning: "r",
      planNext: "p",
    });
    expect(d.orders[0]).toMatchObject({ symbol: "QQQ", horizonDays: 40, invalidation: "breaks trend", confidence: "high" });
    expect(d.orders[1]!.horizonDays).toBeUndefined();
    expect(d.orders[1]!.confidence).toBeUndefined();
  });
});
