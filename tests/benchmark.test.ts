import { describe, expect, test } from "bun:test";
import { computeBenchmark, describeBenchmark } from "../src/benchmark";
import { BENCHMARK_START } from "../src/config";
import { buildState } from "../src/dashboard/state";
import { makeSlot } from "../src/slots";
import { runOnce } from "../src/run";
import type { Bar } from "../src/types";
import { setup } from "./helpers";

const bar = (date: string, close: number): Bar => ({ date, high: close, low: close, close });

describe("the account against the index", () => {
  test("both lines start from the close before the start date", () => {
    const b = computeBenchmark({
      symbol: "SPY",
      start: "2026-11-30",
      history: [
        { date: "2026-11-26", equity: 100_000 },
        { date: "2026-11-27", equity: 98_000 },
        { date: "2026-11-30", equity: 99_000 },
        { date: "2026-12-01", equity: 99_960 },
      ],
      bars: [bar("2026-11-26", 690), bar("2026-11-27", 700), bar("2026-11-30", 707), bar("2026-12-01", 714)],
    })!;
    expect(b.baseDate).toBe("2026-11-27");
    expect(b.baseEquity).toBe(98_000);
    expect(b.points.map((p) => p.date)).toEqual(["2026-11-27", "2026-11-30", "2026-12-01"]);
    expect(b.points[2]!.benchmark).toBeCloseTo(98_000 * 1.02, 6);
    expect(b.botReturn).toBeCloseTo(0.02, 6);
    expect(b.benchmarkReturn).toBeCloseTo(0.02, 6);
    expect(b.excess).toBeCloseTo(0, 6);
  });

  test("the live point replaces today's close and the drawdowns are measured on both lines", () => {
    const b = computeBenchmark({
      symbol: "SPY",
      start: "2026-11-30",
      history: [
        { date: "2026-11-27", equity: 100_000 },
        { date: "2026-11-30", equity: 101_000 },
        { date: "2026-12-01", equity: 95_950 },
      ],
      bars: [bar("2026-11-27", 100), bar("2026-11-30", 110), bar("2026-12-01", 99)],
      now: { date: "2026-12-01", equity: 96_000, price: 105 },
    })!;
    expect(b.points).toHaveLength(3);
    expect(b.points[2]).toEqual({ date: "2026-12-01", equity: 96_000, benchmark: 105_000 });
    expect(b.excess).toBeCloseTo(-0.09, 6);
    expect(b.botMaxDrawdown).toBeCloseTo(1 - 96_000 / 101_000, 6);
    expect(b.benchmarkMaxDrawdown).toBeCloseTo(1 - 105 / 110, 6);
    expect(describeBenchmark(b)).toBe("since 2026-11-30: account -4.00%, SPY buy-and-hold +5.00%, behind by 9.00 points");
  });

  test("no history before or after the start: no comparison yet", () => {
    expect(computeBenchmark({ symbol: "SPY", start: "2026-11-30", history: [], bars: [bar("2026-11-27", 1)] })).toBeNull();
    expect(
      computeBenchmark({ symbol: "SPY", start: "2026-11-30", history: [{ date: "2026-11-27", equity: 1 }], bars: [] }),
    ).toBeNull();
  });

  test("the run gives it to the brain and to the report, and the dashboard shows it", async () => {
    const t = setup({
      seed: {
        equityHistory: [{ date: "2026-11-27", equity: 100_000 }],
        bars: { SPY: [bar("2026-11-27", 400)] },
      },
    });
    let prompt = "";
    const brain = { decide: async (p: string) => ((prompt = p), { orders: [], reasoning: "Hold.", planNext: "Check." }) };
    const now = () => new Date("2026-12-01T14:41:00Z"); // 09:41 New York, the opening run
    const r = await runOnce(makeSlot("2026-12-01", "15:40"), false, t.deps({ brain, now }));
    expect(r.status).toBe("done");
    expect(BENCHMARK_START).toBe("2026-11-30");
    // The fake SPY price is 500: +25% for the index, 0% for an account that held cash.
    expect(prompt).toContain('"benchmarkReturnPct": 25');
    expect(prompt).toContain('"excessReturnPctPoints": -25');
    expect(t.notifier.messages.some((m) => m.includes("Vs index: since 2026-11-30: account +0.00%, SPY buy-and-hold +25.00%"))).toBe(true);

    const s = await buildState(t.paths, t.broker, now(), { fake: true, redact: (x) => x });
    expect(s.benchmark.ok && s.benchmark.value?.benchmarkReturn).toBeCloseTo(0.25, 6);
  });

  test("the dashboard says why when the comparison cannot be computed", async () => {
    const t = setup();
    t.broker.getEquityHistory = async () => {
      throw new Error("history down");
    };
    const s = await buildState(t.paths, t.broker, new Date("2026-12-01T14:41:00Z"), { fake: true, redact: (x) => x });
    expect(s.benchmark).toEqual({ ok: false, error: "history down" });
    expect(s.broker.ok).toBe(true);
  });
});
