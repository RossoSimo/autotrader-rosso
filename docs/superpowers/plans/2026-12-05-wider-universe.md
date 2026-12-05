# Wider Universe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Widen the trading universe from 9 to 72 sector-tagged tickers. The brain sees a compact row for each ticker and full detail for a shortlist screened in code. The cage gains a per-sector cap and new limits.

**Architecture:** `config.ts` holds a `{symbol, sector}` table from which `UNIVERSE` is derived. A new pure `screen.ts` turns signals into compact rows plus a shortlist. `prompt.ts` writes both compactly, `run.ts` fetches news for the shortlist, and `cage.ts` trims buys to the ticker and sector caps.

**Tech Stack:** Bun 1.4.5, TypeScript, `bun test`. No runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-05-wider-universe-design.md`

## Global Constraints

- No runtime dependencies. Plain TypeScript, `bun test`, `bun run typecheck` must pass after every task.
- Limits (owner-confirmed): `MAX_TICKERS = 8`, `MAX_WEIGHT = 0.15`, `MAX_SECTOR_WEIGHT = 0.35`, `MAX_TRADES_PER_DAY = 10`, `SHORTLIST_SIZE = 15`, `NEWS_MAX_ITEMS = 30`.
- Unchanged: `MAX_RISK_PER_TRADE = 0.01`, `MAX_DAILY_LOSS = 0.03`, the stop settings, `BENCHMARK`, `BENCHMARK_START`, the schedule.
- The cage stays a pure function. Every change to it gets a test.
- `--fake` must keep working (`bun run once --fake --slot 15:40 --force`).
- Write user-facing text (prompt, reasons, report, dashboard) in the existing plain style: full sentences, no jargon.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work on branch `wider-universe`.

## Review Focus

1. **A held ticker that isn't in the universe** (the owner removed it from the list). It must still be sellable, still appear in the prompt as held, and still get its stop. Test in Task 2 and Task 4.
2. **A rotation within one sector in the same run** (sell NVDA, buy AMD with technology at 35%). The buy must fit. Test in Task 2.
3. **A run where the daily bars fail** (no signals, so no shortlist). News must fall back to held + SPY + QQQ, and the prompt must still build. Test in Task 5.
4. **A ticker with no latest price** (thin IEX trade). Its row shows `price: null`, a buy is rejected for the missing price, and nothing crashes. Test in Task 3 and the existing cage test.
5. **The prompt growing past what the brain handles.** The `universeTable` + `shortlist` text for 69 tickers plus 23 shortlisted/held must stay under 12,000 characters. Test in Task 4.

---

### Task 1: Universe table, sectors and new limits

**Files:**
- Modify: `src/config.ts` (the `UNIVERSE` line and the limits block)
- Test: `tests/universe.test.ts` (new); update `tests/units.test.ts` cage tests that pin the old numbers (`max 5 tickers`, `20% cap`) and `tests/required.test.ts` test 4.

**Interfaces:**
- Produces:
  - `type Sector = "broad" | "gold" | "bonds" | "technology" | "communication" | "consumer discretionary" | "consumer staples" | "health care" | "financials" | "energy" | "industrials" | "materials" | "utilities" | "real estate" | "other"`
  - `UNIVERSE_TABLE: readonly { symbol: string; sector: Sector }[]`: the 69 tickers in the spec's table, in that order.
  - `UNIVERSE: readonly string[]`: `UNIVERSE_TABLE.map(t => t.symbol)`. It's no longer `as const`, so check callers that relied on the literal type.
  - `sectorOf(symbol: string): Sector`: `"other"` for a symbol not in the table.
  - `MAX_TICKERS = 8`, `MAX_WEIGHT = 0.15`, `MAX_SECTOR_WEIGHT = 0.35`, `MAX_TRADES_PER_DAY = 10`, `SHORTLIST_SIZE = 15`, `NEWS_MAX_ITEMS = 30`.

- [ ] **Step 1: Write failing tests in `tests/universe.test.ts`**

```ts
test("the universe has 72 unique tickers, each with a sector", () => {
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
```

- [ ] **Step 2: Run `bun test tests/universe.test.ts`.** Expected: FAIL (`UNIVERSE_TABLE` not exported).
- [ ] **Step 3: Implement the table, `sectorOf` and the new limits in `src/config.ts`.** Keep the doc comments style.
- [ ] **Step 4: Update the old-number tests.** In `tests/units.test.ts`, "max 5 tickers" becomes "max 8 tickers": 8 positions across different sectors, so the sector cap doesn't fire. The "20% cap" test moves to Task 2, so delete it here. Leave `tests/required.test.ts` test 4 for Task 2.
- [ ] **Step 5: Run `bun test && bun run typecheck`.** Expected: PASS, except `required.test.ts` test 4 if it now fails on the weight message. If so, mark it `test.todo` with a comment pointing to Task 2.
- [ ] **Step 6: Commit** `Widen the universe to 69 tickers with sectors and new limits`.

### Task 2: Cage: trim to the ticker and sector caps, sells outside the universe

**Files:**
- Modify: `src/cage.ts` (universe check near line 102; the weight check near line 160)
- Test: `tests/units.test.ts` (`describe("cage")`), `tests/required.test.ts` test 4; `CONTRACT.md` lines 60–64 and 93, and the README "The cage" bullet (line 58)

**Interfaces:**
- Consumes: `sectorOf`, `MAX_WEIGHT`, `MAX_SECTOR_WEIGHT`, `UNIVERSE` from Task 1.
- Produces: unchanged `applyCage(input: CageInput): CageResult`.

Rules to implement, in this order for a buy, after the existing risk trim:
1. **Ticker weight:** room = `MAX_WEIGHT × equity − (held value + pending buys × price)`. Trim qty to `floor(room / price)`. Reject when that is `< 1`, with the reason `"{SYM} would be {x}% of the account (max 15.0%)"`. The `why` of a trimmed order appends `(trimmed by the cage from A to B shares: at most 15.0% of the account per ticker)`.
2. **Sector weight:** sector value = held market value in that sector, minus positions fully or partly sold by sells admitted earlier in this run (at their price), plus pending buys and buys admitted earlier in this run. Trim to `floor((MAX_SECTOR_WEIGHT × equity − sector value) / price)`. Reject when `< 1` with `"{sector} would be {x}% of the account (max 35.0% per sector)"`. Trimmed `why`: `(trimmed by the cage from A to B shares: at most 35.0% of the account per sector)`.
3. Cash, then the ticker-count check, as today.

Sells: the universe check becomes "buys must be in the universe; sells must be of a held ticker or in the universe". A sell of a non-universe ticker that isn't held keeps the old rejection.

- [ ] **Step 1: Write failing tests** in `describe("cage")`, with `equity = 100_000`, prices set per test:

```ts
test("a buy above 15% of the account is trimmed to fit", ...);
//   positions: [pos("AAPL", 50, 200, 200)] (10%); buy("AAPL", 50) at 200 -> admitted qty 25; why contains "at most 15.0% of the account per ticker"
test("a buy that cannot add one share under 15% is rejected", ...);
//   pos("AAPL", 75, 200, 200) (15%); buy("AAPL", 1) -> reason contains "max 15.0%"
test("the sector cap counts stocks and the sector ETF together and trims", ...);
//   positions NVDA 14% + XLK 14% (technology 28%); buy AMD worth 10% -> trimmed to 7%; why contains "35.0% of the account per sector"
test("a full sector rejects the buy", ...);
//   technology at 35%; buy AMD 1 share -> reason contains "technology would be" and "max 35.0% per sector"
test("a sell earlier in the run frees sector room for a buy", ...);
//   technology at 35% with NVDA 14%; proposed: sell all NVDA, buy AMD worth 10% -> both admitted, AMD untrimmed
test("sells are never limited by the sector cap", ...);
test("an existing position above 15% is not force-sold", ...);
//   pos("SPY", 40, 500, 500) (20%), no proposals -> admitted is empty
test("a held ticker outside the universe can be sold, but not bought", ...);
//   pos("ZZZZ", 10, 50, 50); proposed: sell ZZZZ 10 -> admitted; buy ZZZZ 1 -> "not in the allowed universe"
```

Keep the risk trim from biting: give each test `distances` of `0.05` and positions small enough that 1% risk allows the quantities.

- [ ] **Step 2: Run `bun test tests/units.test.ts`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement the rules in `applyCage`.** Put sector value in a small local helper `sectorValue(sector: Sector): number` inside `applyCage` that reads `pos`, `open`, `admitted` and `priceOf`.
- [ ] **Step 4: Update `tests/required.test.ts` test 4** (and its title) to "ticker outside the universe rejected, 40% on one ticker trimmed". `XYZ` is still rejected. `NVDA` is admitted with a `why` containing `"trimmed by the cage"`, at a qty whose value is ≤ 15% of equity. `AAPL` is admitted. Update the trade-symbols assertion and the report assertions to match.
- [ ] **Step 5: Update `CONTRACT.md` and `README.md`.** List the universe as "69 tickers in 14 groups, listed in `src/config.ts`", and the limits as at most 8 tickers, 15% each, 35% per sector, 10 orders a day. Contract test 4 now says the 40% buy is trimmed to 15%. Also change "at most 20" headlines to 30, and "on the universe" to "on the held and shortlisted tickers".
- [ ] **Step 6: Run `bun test && bun run typecheck`.** Expected: PASS.
- [ ] **Step 7: Commit** `Trim buys to 15% per ticker and 35% per sector; never trap a held ticker`.

### Task 3: The screen

**Files:**
- Create: `src/screen.ts`
- Test: `tests/universe.test.ts`

**Interfaces:**
- Consumes: `TickerSignals` from `src/signals.ts`, `sectorOf`, `SHORTLIST_SIZE`, `UNIVERSE`.
- Produces:
  - `interface UniverseRow { symbol: string; sector: Sector; momentumRank: number | null; trend: TickerSignals["trend"]; return1mPct: number | null; vsSma200Pct: number | null; volatility20dPct: number | null; price: number | null }`
  - `interface ShortlistEntry { symbol: string; score: number | null; why: "top score" | "held" | "top score, held" }`
  - `screen(tickers: TickerSignals[], prices: Record<string, number>, held: string[]): { rows: UniverseRow[]; shortlist: ShortlistEntry[] }`
    - `rows`: one per entry in `tickers`, plus a row for each held symbol missing from `tickers`. Those rows get null figures and `sectorOf(symbol)`. Sorted by `momentumRank` ascending, nulls last, then by symbol.
    - Score: the mean of the percentile ranks (0 = worst, 1 = best, across tickers that have the figure) of `momentum12_1Pct` and `vsBenchmark3mPts`, over the figures present. With neither, the score is `null`. `trend === "down"` subtracts `0.25`. Round to 2 decimals.
    - `shortlist`: the top `SHORTLIST_SIZE` non-null scores (ties broken by symbol), then every held symbol not already in them (`why: "held"`). A top-score ticker that is also held gets `"top score, held"`.

- [ ] **Step 1: Write failing tests:**

```ts
test("the shortlist is the top 15 by score plus every held ticker", ...);
//   20 synthetic TickerSignals with ascending momentum12_1Pct and vsBenchmark3mPts; held = ["T00", "ZZZZ"]
//   -> shortlist length 17; first entry is T19; T00 has why "held"; ZZZZ is included with score null and why "held"
test("a down trend costs a quarter of the score", ...);
//   two tickers with identical figures, one trend "down": the score difference is 0.25
test("a ticker with no figures gets a row but no place on merit", ...);
//   all-null signals -> its row exists with momentumRank null, it's not in the shortlist unless held
test("rows carry the latest price, or null when there is none", ...);
test("rows are sorted by momentum rank, unknown ranks last", ...);
```

Build the fixture `TickerSignals` with a small `sig(symbol, overrides)` helper in the test file.

- [ ] **Step 2: Run `bun test tests/universe.test.ts`.** Expected: FAIL (`screen` missing).
- [ ] **Step 3: Implement `screen` in `src/screen.ts`.** It's pure: no I/O and no config reads beyond the constants.
- [ ] **Step 4: Run `bun test tests/universe.test.ts && bun run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `Screen the universe: a row for every ticker, a shortlist for the brain`.

### Task 4: The prompt

**Files:**
- Modify: `src/prompt.ts`
- Test: `tests/universe.test.ts`; adjust `tests/strategy.test.ts` "the prompt carries…" and `tests/news.test.ts` if they assert the removed `signals`/`latestPrices`/`stopDistanceForNewBuys` keys or the symbol list in the rules line.

**Interfaces:**
- Consumes: `screen`, `UniverseRow`, `ShortlistEntry` from Task 3.
- Produces: `PromptContext` gains `screened?: { rows: UniverseRow[]; shortlist: ShortlistEntry[] } | null`. `buildPrompt(c)` keeps its signature. Exported helper `formatUniverseTable(rows: UniverseRow[]): string` and `formatShortlist(c: PromptContext): string` (used by the size test).

Prompt changes:
- Remove the `signals`, `latestPrices` and `stopDistanceForNewBuys` keys from the pretty-printed `state`. Keep `marketRegime`.
- After the JSON state, add two compact sections:
  - `## universeTable`: the header line `symbol sector momentumRank trend return1mPct vsSma200Pct volatility20dPct price`, then one space-separated line per row (`-` for null; sector with spaces replaced by `_`).
  - `## shortlist`: one line per entry, `JSON.stringify` without indentation, of `{ symbol, why, score, ...TickerSignals fields, price, stopDistanceForNewBuys }`.
  - When `screened` is null: `universeTable: unavailable this run (no daily bars); every ticker in the universe is still allowed: <UNIVERSE joined by spaces>`, and `shortlist: held tickers only` with lines for the held ones (price and stop distance, no signals).
- Rules line: `universe: any ticker in universeTable (${UNIVERSE.length} tickers); at most ${MAX_TICKERS} tickers; at most ${MAX_WEIGHT*100}% of equity per ticker and ${MAX_SECTOR_WEIGHT*100}% per sector (sector in universeTable); bigger buys are trimmed;`
- In "How to decide", add: `- The shortlist is where the screen points (top momentum and strength against the benchmark, plus what you hold). It is not a limit: you may buy any ticker in universeTable, and when you go outside the shortlist say why.`
- News symbol filter: keep symbols in `screened.shortlist` ∪ held (all of `UNIVERSE` when `screened` is null).

- [ ] **Step 1: Write failing tests:**

```ts
test("every universe ticker has a row; only shortlisted and held get full detail", ...);
//   buildPrompt with 69 synthetic signals, 3 held (one outside the universe, "ZZZZ"):
//   every UNIVERSE symbol appears at the start of a line in the universeTable section;
//   the shortlist section has 15 + held-not-top lines; a non-shortlisted ticker's symbol has no "momentum12_1Pct" line.
test("the new sections stay under 12,000 characters for 69 tickers and 23 shortlisted", ...);
//   (formatUniverseTable(rows) + formatShortlist(ctx)).length < 12_000, with 8 held outside the top 15
test("without daily bars the prompt still builds and says the whole universe is allowed", ...);
test("the rules state the sector cap and that the shortlist is not a limit", ...);
//   prompt contains "35% per sector" and "It is not a limit"
```

- [ ] **Step 2: Run `bun test tests/universe.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement the changes in `src/prompt.ts`.**
- [ ] **Step 4: Fix the assertions in `tests/strategy.test.ts` and `tests/news.test.ts`** that relied on the removed keys. For example, `'"momentumRank"'` becomes `"momentumRank"` inside the universeTable header.
- [ ] **Step 5: Run `bun test && bun run typecheck`.** Expected: PASS.
- [ ] **Step 6: Commit** `Show the brain the whole universe compactly and the shortlist in full`.

### Task 5: The run

**Files:**
- Modify: `src/run.ts` (lines ~131–160, the report call), `src/report.ts` (`formatReport`), `src/types.ts` (`RunOutcome` if the shortlist is carried there)
- Test: `tests/news.test.ts`, `tests/strategy.test.ts`

**Interfaces:**
- Consumes: `screen` (Task 3), `PromptContext.screened` (Task 4).
- Produces: the baton gains `shortlist?: string[]` (symbols), and the report gains the line `Shortlist: SYM, SYM, …` after the decision lines.

Order inside the run:
1. Prices for `UNIVERSE` ∪ held symbols, and bars for the same set (as today, with the wider list).
2. `distances` for that same set.
3. `signals = computeSignals(bars, UNIVERSE)` when there are bars, then `screened = signals ? screen(signals.tickers, prices, held) : null`.
4. News symbols = `screened.shortlist` symbols, or `[...held, "SPY", "QQQ"]` (deduplicated) when `screened` is null. Fetch with `NEWS_MAX_ITEMS`.
5. Benchmark, scorecard and prompt as today, with `screened` passed in.

- [ ] **Step 1: Write failing tests:**

```ts
test("news is asked only for the shortlist and held tickers", ...);
//   seed bars for a few tickers and news on a shortlisted ticker and on a universe ticker outside the shortlist:
//   the prompt contains the first headline, not the second
test("when the bars fail, news falls back to held tickers plus SPY and QQQ", ...);
//   broker whose getDailyBars throws; a headline on QQQ reaches the prompt; the run status is "done"
test("the report and the baton name the shortlist", ...);
//   report contains "Shortlist: "; baton.shortlist is an array including the held tickers
```

For the bars-failure test, wrap the fake broker: `Object.assign(Object.create(t.broker), { getDailyBars: async () => { throw new Error("down"); } })`, or pass a stub through `t.deps({ broker })`.

- [ ] **Step 2: Run `bun test tests/news.test.ts tests/strategy.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement the changes in `run.ts`, `report.ts` and `types.ts`.**
- [ ] **Step 4: Run `bun test && bun run typecheck && bun run once --fake --slot 15:40 --force`.** Expected: PASS, and the fake run finishes and prints its report with a `Shortlist:` line.
- [ ] **Step 5: Commit** `Fetch news for the shortlist and report it`.

### Task 6: Dashboard

**Files:**
- Modify: `src/dashboard/state.ts` (`rules`, positions), `dashboard/dashboard.js` (`renderPositions`), `dashboard/app.css` if the collapsible list needs styling
- Test: `tests/dashboard.test.ts`

**Interfaces:**
- Produces: `rules` gains `maxSectorWeight: number` and `sectors: { sector: Sector; symbols: string[] }[]` (in `UNIVERSE_TABLE` order). `universe` stays for compatibility. Each position gains `sector: Sector`.

- [ ] **Step 1: Write a failing test in `tests/dashboard.test.ts`.** State built with the fake broker has `rules.maxSectorWeight === 0.35`, `rules.sectors.flatMap(s => s.symbols).length === 69`, and every position has a `sector`.
- [ ] **Step 2: Run `bun test tests/dashboard.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement the state, then the front end.**
  - The positions meta line becomes `Max 8 tickers, 15% of equity each and 35% per sector, each with a trailing stop …`.
  - Each position row shows its sector under the symbol (`<span class="sub">`).
  - The empty state and a line under the table show `Universe: 69 tickers` in a `<details>` element whose body lists each sector and its tickers.
- [ ] **Step 4: Run `bun test && bun run typecheck`, then `bun run dashboard --fake`** and look at http://127.0.0.1:4173. Expected: tests PASS, and the page shows the sector under each position and an expandable universe list.
- [ ] **Step 5: Commit** `Dashboard: sectors, the sector cap and the full universe`.

### Task 7: Pull request

- [ ] **Step 1:** `bun test && bun run typecheck`. Expected: all pass.
- [ ] **Step 2:** Push `wider-universe` and open a PR titled `Widen the universe to 69 tickers, with a screen and a sector cap`, using the repo's PR template checklist. Say it's a v0.3.0 candidate and that no release will be cut without the owner's OK. End the body with the Claude Code attribution line.
