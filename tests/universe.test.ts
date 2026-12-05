import { expect, test } from "bun:test";
import { UNIVERSE, UNIVERSE_TABLE, sectorOf } from "../src/config";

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
