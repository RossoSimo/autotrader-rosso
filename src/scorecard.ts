import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readBaton } from "./baton";
import type { Confidence, Side } from "./types";

/** One of the brain's own past orders, judged against the benchmark over the same days. */
export interface ScoredDecision {
  runId: string;
  symbol: string;
  side: Side;
  why: string;
  confidence?: Confidence;
  horizonDays?: number;
  invalidation?: string;
  /** The ticker's move since the decision, and the benchmark's, in percent. */
  symbolMovePct: number;
  benchmarkMovePct: number;
  /**
   * Points gained by the order against not placing it, where idle money counts as the benchmark (the
   * cash sweep's default). A buy: the ticker's move minus the benchmark's. A sell: the benchmark's move
   * minus the ticker's (selling a laggard was right); selling the benchmark itself goes to cash, so minus its move.
   */
  edgeVsBenchmarkPts: number;
}

export interface Scorecard {
  decisions: ScoredDecision[];
  /** Mean edge over the decisions listed, and how many of them beat the benchmark. */
  averageEdgePts: number | null;
  beatBenchmark: number;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * The brain's discretionary orders from the history of batons that went out, newest last. Orders the
 * program sent itself (stop losses, cash sweeps) are left out, and so are batons from before
 * prices were recorded.
 */
export function buildScorecard(historyDir: string, prices: Record<string, number>, benchmark: string, max = 15): Scorecard {
  const decisions: ScoredDecision[] = [];
  if (existsSync(historyDir)) {
    const files = readdirSync(historyDir).filter((f) => /^\d{4}-\d{2}-\d{2}-\d{4}(\.\d+)?\.json$/.test(f)).sort();
    for (const file of files) {
      const read = readBaton(join(historyDir, file));
      if (read.kind !== "ok") continue;
      const b = read.baton;
      const benchNow = prices[benchmark];
      for (const o of b.ordersSubmitted) {
        const now = prices[o.symbol];
        if (o.forced || !o.outcome.startsWith("submitted") || !o.price || !b.benchmarkPrice || !now || !benchNow) continue;
        const move = (now / o.price - 1) * 100;
        const benchMove = (benchNow / b.benchmarkPrice - 1) * 100;
        decisions.push({
          runId: b.runId,
          symbol: o.symbol,
          side: o.side,
          why: o.why,
          ...(o.confidence ? { confidence: o.confidence } : {}),
          ...(o.horizonDays ? { horizonDays: o.horizonDays } : {}),
          ...(o.invalidation ? { invalidation: o.invalidation } : {}),
          symbolMovePct: r2(move),
          benchmarkMovePct: r2(benchMove),
          edgeVsBenchmarkPts: r2(o.side === "buy" ? move - benchMove : o.symbol === benchmark ? -move : benchMove - move),
        });
      }
    }
  }
  const recent = decisions.slice(-max);
  const edges = recent.map((d) => d.edgeVsBenchmarkPts);
  return {
    decisions: recent,
    averageEdgePts: edges.length ? r2(edges.reduce((a, b) => a + b, 0) / edges.length) : null,
    beatBenchmark: edges.filter((e) => e > 0).length,
  };
}
