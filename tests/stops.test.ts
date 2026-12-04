import { describe, expect, test } from "bun:test";
import { DEFAULT_FAKE_STATE } from "../src/broker/fake";
import { runOnce } from "../src/run";
import { makeSlot } from "../src/slots";
import { averageTrueRange, planStops, stopDistance, stopDistanceFor } from "../src/stops";
import type { Bar, BrokerOrder, Decision } from "../src/types";
import { setup, trades } from "./helpers";

/** Flat bars whose every day spans `range` around `price`, so the ATR is exactly `range`. */
const bars = (price: number, range: number, n = 20): Bar[] =>
  Array.from({ length: n }, (_, i) => ({ date: `2026-09-${String(i + 1).padStart(2, "0")}`, high: price + range / 2, low: price - range / 2, close: price }));

const prices = DEFAULT_FAKE_STATE.prices;
const opening = makeSlot("2026-09-24", "15:40");
const midSession = makeSlot("2026-09-24", "18:30");
const hold: Decision = { orders: [], reasoning: "Hold.", planNext: "Check." };
const sell = (symbol: string, qty: number): Decision => ({ orders: [{ symbol, side: "sell", qty, why: "x" }], reasoning: "Sell.", planNext: "Check." });
const working = (orders: BrokerOrder[]) =>
  orders.filter((o) => o.type === "stop" && o.status === "new").map((o) => `${o.symbol} ${o.qty} @ ${o.stopPrice}`).sort();

describe("stop distance", () => {
  test("3 x ATR, held between 4% and 15%; fallback without enough bars; the benchmark a fixed 15%", () => {
    expect(averageTrueRange(bars(500, 8))).toBeCloseTo(8);
    expect(stopDistance(bars(500, 8)).distance).toBeCloseTo(0.048); // 1.6% a day
    expect(stopDistance(bars(230, 1)).distance).toBe(0.04); // too calm: the floor
    expect(stopDistance(bars(250, 15)).distance).toBe(0.15); // too wild: the ceiling
    expect(stopDistance(bars(500, 8, 10))).toMatchObject({ distance: 0.03, basis: expect.stringContaining("fallback") });
    expect(stopDistanceFor("SPY", bars(500, 8))).toMatchObject({ distance: 0.15, basis: expect.stringContaining("benchmark") });
    expect(stopDistanceFor("QQQ", bars(500, 8)).distance).toBeCloseTo(0.048);
  });

  test("the true range counts the gap from the previous close", () => {
    const gap: Bar[] = [...bars(100, 1, 14), { date: "2026-09-30", high: 106, low: 105, close: 105.5 }];
    // The last day's range is 1 but it opened 5.5 above the last close: its true range is 6.
    expect(averageTrueRange(gap)).toBeCloseTo((13 * 1 + 6) / 14);
  });

  test("a stop already working at the broker is never lowered", () => {
    const pos = [{ symbol: "SPY", qty: 10, avgEntryPrice: 500, currentPrice: 505, marketValue: 5050 }];
    const stop = { type: "stop", side: "sell", symbol: "SPY", stopPrice: 488, qty: 10 } as BrokerOrder;
    const wide = { SPY: { distance: 0.06, basis: "6.0%" } };
    expect(planStops(pos, [stop], wide)[0]).toMatchObject({ stopPrice: 488, basis: expect.stringContaining("kept") });
    // It trails the higher of cost and the last price.
    expect(planStops(pos, [], wide)[0]).toMatchObject({ stopPrice: 474.7, basis: "6.0% below the last price" });
  });

  test("the stop trails a winner up, and stays put when the price falls back", () => {
    const wide = { QQQ: { distance: 0.05, basis: "5.0%" } };
    const up = [{ symbol: "QQQ", qty: 10, avgEntryPrice: 400, currentPrice: 440, marketValue: 4400 }];
    expect(planStops(up, [], wide)[0]!.stopPrice).toBe(418);
    const stop = { type: "stop", side: "sell", symbol: "QQQ", stopPrice: 418, qty: 10 } as BrokerOrder;
    const back = [{ ...up[0]!, currentPrice: 425, marketValue: 4250 }];
    expect(planStops(back, [stop], wide)[0]!.stopPrice).toBe(418);
  });
});

describe("stops at Alpaca", () => {
  test("every buy leaves a stop for all its shares, priced from each ticker's own volatility", async () => {
    const t = setup({ seed: { bars: { SPY: bars(500, 8), GLD: bars(230, 1) } } });
    const r = await runOnce(opening, false, t.deps());
    expect(working(t.broker.load().orders)).toEqual(["GLD 5 @ 220.8", "SPY 10 @ 425"]);
    if (r.status !== "done") throw new Error(r.status);
    expect(r.baton.stops!.map((s) => s.outcome)).toEqual(["placed", "placed"]);
    expect(t.notifier.messages.at(-1)).toContain("Stops at Alpaca:\n• SPY 10 at $425.00: placed");
  });

  test("a second run keeps the stops instead of stacking new ones", async () => {
    const t = setup();
    await runOnce(opening, false, t.deps());
    const r = await runOnce(midSession, false, t.deps({ brain: { decide: async () => hold } }));
    if (r.status !== "done") throw new Error(r.status);
    expect(r.baton.stops!.map((s) => s.outcome)).toEqual(["kept, already at Alpaca", "kept, already at Alpaca"]);
    expect(t.broker.load().orders.filter((o) => o.type === "stop")).toHaveLength(2);
  });

  test("selling part of a position cancels the stop first, then resizes it without lowering it", async () => {
    const t = setup();
    await runOnce(opening, false, t.deps());
    const r = await runOnce(midSession, false, t.deps({ brain: { decide: async () => sell("SPY", 4) } }));
    if (r.status !== "done") throw new Error(r.status);
    expect(r.baton.ordersSubmitted[0]!.outcome).toBe("submitted (filled)");
    expect(working(t.broker.load().orders)).toEqual(["GLD 5 @ 223.1", "SPY 6 @ 425"]);
  });

  test("selling a whole position leaves no stop behind (it could open a short)", async () => {
    const t = setup();
    await runOnce(opening, false, t.deps());
    await runOnce(midSession, false, t.deps({ brain: { decide: async () => sell("GLD", 5) } }));
    expect(working(t.broker.load().orders)).toEqual(["SPY 10 @ 425"]);
    expect(t.broker.load().positions.GLD).toBeUndefined();
  });

  test("a stop that fired between runs: the next run sees the sale and places nothing", async () => {
    const t = setup();
    await runOnce(opening, false, t.deps());
    const s = t.broker.load();
    t.broker.save({ ...s, prices: { ...s.prices, SPY: 420 } });
    const r = await runOnce(midSession, false, t.deps({ brain: { decide: async () => hold } }));
    if (r.status !== "done") throw new Error(r.status);
    const spy = t.broker.load().orders.find((o) => o.clientOrderId === "2026-09-24-1540-SPY-stop")!;
    expect(spy).toMatchObject({ status: "filled", filledQty: 10, filledAvgPrice: 420 });
    expect(r.baton.ordersSubmitted).toHaveLength(0); // no forced sell on top
    expect(working(t.broker.load().orders)).toEqual(["GLD 5 @ 223.1"]);
  });

  test("a stop left on a ticker no longer held is cancelled", async () => {
    const t = setup({ seed: { cash: 100_000 } });
    await runOnce(opening, false, t.deps());
    const s = t.broker.load(); // the position vanishes behind the program's back
    delete s.positions.GLD;
    t.broker.save(s);
    const r = await runOnce(midSession, false, t.deps({ brain: { decide: async () => hold } }));
    if (r.status !== "done") throw new Error(r.status);
    expect(r.baton.stops!.find((x) => x.symbol === "GLD")).toMatchObject({ outcome: "cancelled (canceled)" });
    expect(working(t.broker.load().orders)).toEqual(["SPY 10 @ 425"]);
  });

  test("no stop is touched at the briefing or with the market closed", async () => {
    const t = setup({ seed: { positions: { SPY: { qty: 10, avgEntryPrice: prices.SPY! } } } });
    const r = await runOnce(makeSlot("2026-09-24", "09:00"), false, t.deps());
    if (r.status !== "done") throw new Error(r.status);
    expect(r.baton.stops).toEqual([]);
    expect(t.broker.load().orders).toHaveLength(0);
  });

  test("a position bought before this change gets its stop at the next trading run", async () => {
    const t = setup({ seed: { positions: { SPY: { qty: 10, avgEntryPrice: 490 } } } });
    await runOnce(opening, false, t.deps({ brain: { decide: async () => hold } }));
    expect(trades(t.broker)).toHaveLength(0);
    expect(working(t.broker.load().orders)).toEqual(["SPY 10 @ 425"]); // 15% below the last price, 500, above the cost
  });
});
