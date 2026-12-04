import { describe, expect, test } from "bun:test";
import { parseDecision } from "../src/brain/schema";
import { applyCage, type CageInput } from "../src/cage";
import { assertPaperOnly } from "../src/config";
import { makeRedactor } from "../src/log";
import { dueSlot, firesAt, latestSlotToday, missedSlots, nextSlot, makeSlot, romeFireTime } from "../src/slots";

const base: CageInput = {
  proposed: [],
  runId: "2026-09-24-1540",
  slotName: "opening",
  marketOpen: true,
  account: { equity: 100_000, cash: 100_000, buyingPower: 100_000, lastEquity: 100_000, status: "ACTIVE" },
  positions: [],
  recentOrders: [],
  prices: { SPY: 500, QQQ: 400, IWM: 200, AAPL: 200, MSFT: 400, NVDA: 100 },
  stops: {},
  distances: {},
};
const buy = (symbol: string, qty: number) => ({ symbol, side: "buy" as const, qty, why: "x" });
const pos = (symbol: string, qty: number, avg: number, cur: number) => ({ symbol, qty, avgEntryPrice: avg, currentPrice: cur, marketValue: qty * cur });

describe("cage", () => {
  test("whole shares only, no shorts", () => {
    const r = applyCage({ ...base, proposed: [buy("SPY", 1.5), { symbol: "QQQ", side: "sell", qty: 1, why: "x" }] });
    expect(r.admitted).toHaveLength(0);
    expect(r.rejected.map((x) => x.reason)).toEqual([expect.stringContaining("no shorts"), expect.stringContaining("whole number")]);
  });

  test("no leverage", () => {
    const r = applyCage({ ...base, account: { ...base.account, cash: 1000 }, proposed: [buy("SPY", 3)] });
    expect(r.rejected[0]!.reason).toContain("no leverage");
  });

  test("max 5 tickers", () => {
    const positions = ["SPY", "QQQ", "IWM", "AAPL", "MSFT"].map((s) => pos(s, 1, 100, 100));
    const r = applyCage({ ...base, positions, proposed: [buy("NVDA", 1), buy("SPY", 1)] });
    expect(r.admitted.map((a) => a.symbol)).toEqual(["SPY"]);
    expect(r.rejected[0]!.reason).toContain("more than 5 tickers");
  });

  test("the per-ticker cap counts the existing position: 20% for a single stock, none for the benchmark", () => {
    const r = applyCage({ ...base, positions: [pos("AAPL", 90, 200, 200)], proposed: [buy("AAPL", 11)] });
    expect(r.rejected[0]!.reason).toContain("max 20.0%");
    const index = applyCage({ ...base, positions: [pos("SPY", 100, 500, 500)], proposed: [buy("SPY", 60)] });
    expect(index.admitted.map((a) => `${a.symbol} ${a.qty}`)).toEqual(["SPY 60"]);
  });

  test("price exactly at the stop triggers it; buying a stopped ticker is rejected", () => {
    const r = applyCage({ ...base, positions: [pos("AAPL", 5, 200, 194)], stops: { AAPL: 194 }, proposed: [buy("AAPL", 1)] });
    expect(r.admitted).toEqual([expect.objectContaining({ symbol: "AAPL", side: "sell", qty: 5, forced: true })]);
    expect(r.rejected[0]!.reason).toContain("under stop loss");
  });

  test("briefing rejects everything, including the stop loss", () => {
    const r = applyCage({ ...base, slotName: "briefing", positions: [pos("AAPL", 5, 200, 150)], stops: { AAPL: 194 }, proposed: [buy("SPY", 1)] });
    expect(r.admitted).toHaveLength(0);
    expect(r.rejected).toHaveLength(2);
  });

  test("a buy losing more than 1% at its stop is trimmed, not rejected", () => {
    // 1% of 100k = $1000; NVDA at $100 with a 10% stop risks $10 a share -> at most 100 shares.
    const r = applyCage({ ...base, distances: { NVDA: 0.1 }, proposed: [buy("NVDA", 150)] });
    expect(r.admitted).toEqual([expect.objectContaining({ symbol: "NVDA", qty: 100 })]);
    expect(r.admitted[0]!.why).toContain("trimmed by the cage from 150 to 100");
  });

  test("risk per trade rejects when not even one share fits; buying the benchmark is not a bet and is exempt", () => {
    const account = { ...base.account, equity: 1000, lastEquity: 1000, cash: 1000 };
    const r = applyCage({ ...base, account, distances: { QQQ: 0.1, SPY: 0.15 }, proposed: [buy("QQQ", 1)] });
    expect(r.rejected[0]!.reason).toContain("risk per trade");
    const index = applyCage({ ...base, account, distances: { QQQ: 0.1, SPY: 0.15 }, proposed: [buy("SPY", 1)] });
    expect(index.admitted).toHaveLength(1);
  });

  test("daily loss limit blocks buys but not sells or the stop loss", () => {
    const account = { ...base.account, equity: 96_000, lastEquity: 100_000 };
    const positions = [pos("QQQ", 2, 400, 400), pos("AAPL", 5, 200, 190)];
    const r = applyCage({
      ...base, account, positions, stops: { AAPL: 194 },
      proposed: [buy("SPY", 1), { symbol: "QQQ", side: "sell", qty: 2, why: "x" }],
    });
    expect(r.admitted.map((a) => `${a.side} ${a.symbol}`)).toEqual(["sell AAPL", "sell QQQ"]);
    expect(r.rejected[0]!.reason).toContain("daily loss limit");
  });

  test("trade limit counts today's earlier runs, not this run's own orders", () => {
    const order = (id: string, status = "filled", filledQty = 1) =>
      ({ clientOrderId: id, symbol: "SPY", side: "buy", type: "market", qty: 1, filledQty, status, submittedAt: "", stopPrice: null }) as any;
    const recentOrders = [
      ...["SPY", "QQQ", "IWM", "AAPL", "MSFT"].map((s) => order(`2026-09-24-0940-${s}-buy`)),
      order("2026-09-24-0940-GLD-buy", "canceled", 0), // never traded: not counted
      order("2026-09-23-2140-TLT-sell"), // yesterday: not counted
      order("2026-09-24-1540-NVDA-buy"), // this run, relaunched: not counted
    ];
    const r = applyCage({ ...base, recentOrders, proposed: [buy("NVDA", 1), buy("SPY", 1)] });
    expect(r.admitted.map((a) => a.symbol)).toEqual(["NVDA"]);
    expect(r.rejected[0]!.reason).toContain("trade limit");
  });

  test("duplicate ticker+side in one decision is rejected", () => {
    const r = applyCage({ ...base, proposed: [buy("SPY", 1), buy("SPY", 2)] });
    expect(r.admitted).toHaveLength(1);
    expect(r.rejected[0]!.reason).toContain("duplicate");
  });
});

describe("slots", () => {
  test("missed slots skip weekends", () => {
    // Friday 21:40 -> Monday 15:40: only Monday 09:00 was missed.
    expect(missedSlots("2026-09-25-2140", "2026-09-28-1540").map((s) => s.runId)).toEqual(["2026-09-28-0900"]);
  });
  test("next slot after closing is the next weekday briefing", () => {
    expect(nextSlot(makeSlot("2026-09-25", "21:40")).runId).toBe("2026-09-28-0900");
  });
  test("due slot respects the grace window (Rome time, CEST = UTC+2)", () => {
    expect(dueSlot(new Date("2026-09-24T13:45:00Z"), 30)?.runId).toBe("2026-09-24-1540");
    expect(dueSlot(new Date("2026-09-24T15:00:00Z"), 30)).toBeNull();
    expect(dueSlot(new Date("2026-09-26T13:45:00Z"), 30)).toBeNull(); // Saturday
  });

  // US opens 09:30 and closes 16:00 New York: market slots must stay 10 min after the open
  // and 20 min before the close in every DST combination.
  const romeTimes = (date: string) => ["09:00", "15:40", "18:30", "21:40"].map((t) => romeFireTime(makeSlot(date, t)));
  test("both on summer time (Rome UTC+2, NY UTC-4)", () => {
    expect(romeTimes("2026-09-24")).toEqual(["09:00", "15:40", "18:30", "21:40"]);
  });
  test("both on winter time (Rome UTC+1, NY UTC-5)", () => {
    expect(romeTimes("2026-12-01")).toEqual(["09:00", "15:40", "18:30", "21:40"]);
  });
  test("autumn gap: Rome back on winter time, NY still on summer time", () => {
    expect(romeTimes("2026-10-27")).toEqual(["09:00", "14:40", "17:30", "20:40"]);
    expect(firesAt(makeSlot("2026-10-27", "21:40")).toISOString()).toBe("2026-10-27T19:40:00.000Z"); // 15:40 EDT
    expect(dueSlot(new Date("2026-10-27T19:45:00Z"), 30)?.runId).toBe("2026-10-27-2140");
    expect(dueSlot(new Date("2026-10-27T13:41:00Z"), 30)?.runId).toBe("2026-10-27-1540"); // 14:41 Rome
    expect(dueSlot(new Date("2026-10-27T12:43:00Z"), 30)).toBeNull(); // 13:43 Rome: before the open
  });
  test("spring gap: NY on summer time, Rome still on winter time", () => {
    expect(romeTimes("2027-03-16")).toEqual(["09:00", "14:40", "17:30", "20:40"]);
    expect(latestSlotToday(new Date("2027-03-16T14:00:00Z"))?.name).toBe("opening"); // 15:00 Rome
  });
  test("next run in the report uses the real Rome time", () => {
    expect(romeFireTime(nextSlot(makeSlot("2026-10-27", "09:00")))).toBe("14:40");
  });
});

describe("safety", () => {
  test("refuses the live endpoint", () => {
    expect(() => assertPaperOnly(["https://api.alpaca.markets/v2"], {})).toThrow("Refusing to start");
    expect(() => assertPaperOnly([undefined], { APCA_API_BASE_URL: "https://api.alpaca.markets" })).toThrow("Refusing");
    expect(() => assertPaperOnly(["https://paper-api.alpaca.markets/v2/"], {})).not.toThrow();
  });
  test("redactor masks secrets", () => {
    expect(makeRedactor(["PKSECRET123", ""])("key=PKSECRET123 ok")).toBe("key=*** ok");
  });
  test("brain output is validated", () => {
    expect(() => parseDecision({ orders: "SPY", reasoning: "a", planNext: "b" })).toThrow();
    expect(parseDecision({ orders: [{ symbol: " spy ", side: "buy", qty: 1, why: "w" }], reasoning: "a", planNext: "b" }).orders[0]!.symbol).toBe("SPY");
  });
});
