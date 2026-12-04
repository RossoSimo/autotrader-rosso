import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDecision } from "../src/brain/schema";
import { applyCage, type CageInput } from "../src/cage";
import { runOnce } from "../src/run";
import { buildScorecard } from "../src/scorecard";
import { computeSignals } from "../src/signals";
import { makeSlot } from "../src/slots";
import type { Bar, BrokerOrder, Decision } from "../src/types";
import { setup, trades } from "./helpers";

const base: CageInput = {
  proposed: [],
  runId: "2026-09-24-1540",
  slotName: "opening",
  marketOpen: true,
  account: { equity: 100_000, cash: 100_000, buyingPower: 100_000, lastEquity: 100_000, status: "ACTIVE" },
  positions: [],
  recentOrders: [],
  prices: { SPY: 500, QQQ: 400, IWM: 200, AAPL: 200, MSFT: 400, NVDA: 100, GLD: 230, TLT: 95 },
  stops: {},
  distances: {},
};
const buy = (symbol: string, qty: number) => ({ symbol, side: "buy" as const, qty, why: "x" });

describe("one allocation decision a day", () => {
  test("buys are rejected outside the opening run, sells still pass", () => {
    const positions = [{ symbol: "QQQ", qty: 5, avgEntryPrice: 400, currentPrice: 400, marketValue: 2000 }];
    const r = applyCage({ ...base, slotName: "mid-session", positions, proposed: [buy("AAPL", 1), { symbol: "QQQ", side: "sell", qty: 5, why: "x" }] });
    expect(r.admitted.map((a) => `${a.side} ${a.symbol}`)).toEqual(["sell QQQ"]);
    expect(r.rejected[0]!.reason).toContain("only at the opening run");
  });
});

describe("cash sweep into the benchmark", () => {
  test("cash above the target and the 2% buffer goes into SPY, as a forced order", () => {
    const r = applyCage({ ...base, cashTargetPct: 0 });
    expect(r.admitted).toEqual([expect.objectContaining({ symbol: "SPY", side: "buy", qty: 196, forced: true })]);
    expect(r.admitted[0]!.why).toContain("Cash sweep");
    const kept = applyCage({ ...base, cashTargetPct: 30 });
    expect(kept.admitted[0]!.qty).toBe(140); // (100k - 30k) / 500
  });

  test("the brain's buys are paid first, and no sweep without a cash target or outside the opening", () => {
    const r = applyCage({ ...base, cashTargetPct: 0, proposed: [buy("QQQ", 50)] });
    // QQQ: 50 x 400 = 20k; the sweep takes what is left above 2k: 78k / 500 = 156.
    expect(r.admitted.map((a) => `${a.symbol} ${a.qty}`)).toEqual(["QQQ 50", "SPY 156"]);
    expect(applyCage({ ...base }).admitted).toHaveLength(0);
    expect(applyCage({ ...base, cashTargetPct: 0, slotName: "closing" }).admitted).toHaveLength(0);
  });

  test("small leftovers are not swept", () => {
    const account = { ...base.account, cash: 2_900 };
    expect(applyCage({ ...base, account, cashTargetPct: 0 }).admitted).toHaveLength(0);
  });

  test("skipped, with the reason, after a SPY stop fired or when the brain trades SPY itself", () => {
    const fired = { clientOrderId: "2026-09-23-1540-SPY-stop", symbol: "SPY", side: "sell", type: "stop", stopPrice: 450, qty: 10, filledQty: 10, status: "filled" } as BrokerOrder;
    const r = applyCage({ ...base, cashTargetPct: 0, recentOrders: [fired] });
    expect(r.admitted).toHaveLength(0);
    expect(r.notes[0]).toContain("stop fired");
    const own = applyCage({ ...base, cashTargetPct: 0, proposed: [buy("SPY", 10)] });
    expect(own.admitted.map((a) => `${a.symbol} ${a.qty}`)).toEqual(["SPY 10"]);
    expect(own.notes[0]).toContain("already trades SPY");
  });

  test("a full run sweeps, records the thesis, the prices and the cash target in the baton", async () => {
    const answer: Decision = {
      orders: [{ symbol: "GLD", side: "buy", qty: 20, why: "Gold leads the universe on momentum.", horizonDays: 60, invalidation: "Falls below its 200-day average.", confidence: "medium" }],
      reasoning: "One bet, the rest in the index.",
      planNext: "Check GLD.",
      cashTargetPct: 0,
      cashWhy: "",
    };
    const t = setup({ answer });
    const r = await runOnce(makeSlot("2026-09-24", "15:40"), false, t.deps());
    if (r.status !== "done") throw new Error(r.status);
    expect(trades(t.broker).map((o) => `${o.side} ${o.qty} ${o.symbol}`)).toEqual(["buy 20 GLD", "buy 186 SPY"]);
    const [gld, spy] = r.baton.ordersSubmitted;
    expect(gld).toMatchObject({ price: 230, horizonDays: 60, confidence: "medium", invalidation: "Falls below its 200-day average." });
    expect(gld!.forced).toBeUndefined();
    expect(spy).toMatchObject({ forced: true, price: 500 });
    expect(r.baton).toMatchObject({ benchmarkPrice: 500, cashTargetPct: 0 });
    expect(t.notifier.messages.at(-1)).toContain("BUY 186 SPY");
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
        { clientOrderId: "c", symbol: "SPY", side: "buy", qty: 1, why: "sweep", outcome: "submitted (filled)", price: 400, forced: true },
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

  test("the prompt carries the objective, the signals and the scorecard", async () => {
    let prompt = "";
    const t = setup({ seed: { bars: { SPY: Array.from({ length: 30 }, (_, i) => ({ date: `2026-08-${String(i + 1).padStart(2, "0")}`, high: 500, low: 500, close: 500 })) } } });
    const brain = { decide: async (p: string) => ((prompt = p), { orders: [], reasoning: "Hold.", planNext: "Check." }) };
    await runOnce(makeSlot("2026-09-24", "15:40"), false, t.deps({ brain }));
    expect(prompt).toContain("Beat SPY");
    expect(prompt).toContain('"momentumRank"');
    expect(prompt).toContain('"yourPastDecisions": "none scored yet"');
    expect(prompt).toContain("cashTargetPct");
  });
});

describe("the decision's new fields", () => {
  test("the thesis is kept when valid and dropped when odd; a bad cash target fails the decision", () => {
    const d = parseDecision({
      orders: [
        { symbol: "qqq", side: "buy", qty: 1, why: "x", horizonDays: 40, invalidation: "breaks trend", confidence: "high" },
        { symbol: "GLD", side: "buy", qty: 1, why: "y", horizonDays: -3, confidence: "sure" },
      ],
      reasoning: "r",
      planNext: "p",
      cashTargetPct: 10,
      cashWhy: " downtrend ",
    });
    expect(d.orders[0]).toMatchObject({ symbol: "QQQ", horizonDays: 40, invalidation: "breaks trend", confidence: "high" });
    expect(d.orders[1]!.horizonDays).toBeUndefined();
    expect(d.orders[1]!.confidence).toBeUndefined();
    expect(d).toMatchObject({ cashTargetPct: 10, cashWhy: "downtrend" });
    expect(() => parseDecision({ orders: [], reasoning: "r", planNext: "p", cashTargetPct: 140 })).toThrow("cashTargetPct");
    expect(parseDecision({ orders: [], reasoning: "r", planNext: "p" }).cashTargetPct).toBeUndefined();
  });
});
