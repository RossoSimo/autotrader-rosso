# Wider universe: design

Date: 2026-12-05. Status: cage limits confirmed by the owner; design awaiting approval.

## Intent

The bot's goal is to beat SPY (total return) as an **active trader**. With 9 tickers it has few places to find an edge. This change widens the universe to about 70 liquid US names. It adds a screen in code that points the brain at the most promising ones without hiding the rest.

This is the first of two projects. The second, event-triggered runs during the session, comes after this ships and will reuse the shortlist built here.

## Goals

- A fixed, hand-reviewed universe of about 70 tickers: the current 9, about 50 of the largest liquid US stocks, and the 11 SPDR sector ETFs.
- Every run, the brain sees a **compact one-line row for every ticker** and **full detail** (all signals, stop distance, news) for a **shortlist**: the top names by a score computed in code, plus every held ticker.
- The brain may buy any ticker in the universe, not only the shortlist.
- The cage adapts to a wider book: more positions, smaller ones, and a cap per sector so that "NVDA + AMD + AVGO + XLK" can't become one oversized bet.

## Non-goals

- No universe that rebuilds itself from Alpaca's asset list (option B, rejected: more moving parts, harder to judge).
- No change to the four runs or the schedule. That belongs to project 2.
- No second brain call. The Claude subscription limits will matter once the triggered runs arrive.
- No change to stops (3 × ATR, 4–15%, trailing), the 1% risk per trade, the −3% daily halt, the benchmark or the scorecard logic.

## Anti-goals (a failure even if it works)

- The screen quietly becomes the strategy: the brain only ever buys the top of the momentum list because nothing else is described.
- A prompt so long that the brain's answers get worse or slower, or runs hit the 180 s brain timeout.
- Concentration through the back door: several positions in one sector together worth more than the old 20% single-ticker cap was meant to allow.

## Constraints

- No runtime dependencies (the bot has none today). Plain TypeScript in Bun.
- Alpaca free market data. Daily bars use the SIP feed ending ≥15 minutes ago, and latest trades use IEX. For about 70 symbols, bars come in one paged request and latest trades in one request.
- Everything in the cage stays a pure function with tests. Any change to the cage or stops needs a test covering the new behaviour (repo checklist).
- `main` deploys on merge. The PR must leave the bot working with the live paper account and keep `--fake` working.

## Approaches considered

1. **Shortlist only.** Code ranks the universe, and the brain sees only the top 15 plus held. Smallest prompt, but the screen formula becomes the strategy and anything it misses is invisible.
2. **Compact table of everything, no screen.** The brain sees the whole field. The prompt grows by about 3–4k tokens, and news has no focus.
3. **Both (chosen by the owner).** One compact row per ticker for all, full detail and news for the shortlist plus held. The screen steers attention without blocking anything, news gets a focus, and the shortlist is ready for project 2.

A two-call brain (pick candidates, then decide) was dropped because it doubles Claude calls.

## Design

### The universe (`src/config.ts`)

`UNIVERSE` becomes a table of `{ symbol, sector }`, with the exported symbol list derived from it. The sector labels are the 11 GICS sectors plus `broad` (SPY, QQQ, IWM), `gold` (GLD) and `bonds` (TLT). Sector ETFs map to their own sector (XLK → technology).

Starting list (my call; the owner edits it by hand from time to time):

| Sector | Tickers |
| --- | --- |
| broad | SPY QQQ IWM |
| gold / bonds | GLD / TLT |
| technology | AAPL MSFT NVDA AVGO ORCL CRM AMD ADBE CSCO ACN IBM QCOM TXN INTU NOW AMAT MU PLTR XLK |
| communication | GOOGL META NFLX DIS XLC |
| consumer discretionary | AMZN TSLA HD MCD UBER XLY |
| consumer staples | COST WMT PG KO PEP PM XLP |
| health care | LLY UNH JNJ ABBV MRK TMO ABT AMGN ISRG XLV |
| financials | JPM V MA BAC WFC GS XLF |
| energy | XOM CVX XLE |
| industrials | GE CAT XLI |
| materials | LIN XLB |
| utilities | XLU |
| real estate | XLRE |

That's 69 tickers. BRK.B is left out on purpose: the dot in its symbol is a needless risk in order ids and URLs.

### The screen (`src/screen.ts`, new)

A pure function from the signals (`computeSignals` already handles any universe) to:

- a **compact row** for every ticker: symbol, sector, momentum rank, trend, 1-month return, distance from the 200-day average, 20-day volatility, latest price;
- a **shortlist**: the top `SHORTLIST_SIZE = 15` by score, plus every held ticker (so the shortlist can be up to 15 + held).

**Score (my call; the builder may tune it with a test):** the average of the percentile ranks of `momentum12_1Pct` and `vsBenchmark3mPts`. A ticker whose trend is `down` drops one quartile. A ticker missing either figure is ranked on whatever it has, and with neither it is left out of the shortlist (it still gets its row). The score only decides attention, so it should stay simple and explainable. The prompt shows each shortlisted ticker's score and says why it's there.

### The prompt (`src/prompt.ts`)

- A `universeTable` section: the compact rows, sorted by momentum rank, written as a small header line plus one line per ticker (not pretty-printed JSON, which would triple its size).
- `shortlist`: the full `TickerSignals`, stop distance for a new buy and latest price for each shortlisted or held ticker, with its score and the reason it's there (`top score` / `held`).
- The rules text lists the cage limits including the sector cap. It no longer spells out all 69 symbols; it says "any ticker in universeTable".
- One sentence telling the brain that the shortlist is where the screen points, not a limit: it may buy any ticker in the table, and should say why when it goes outside the shortlist.

### News

Headlines are fetched for held + shortlist tickers only, not all 69. `NEWS_MAX_ITEMS` goes from 20 to 30. The filter on headline symbols in `prompt.ts` uses that same set. In `run.ts` the news fetch moves after the signals, since it needs the shortlist.

*(My call)* When bars fail and no shortlist can be built, news is fetched for the held tickers plus SPY and QQQ, so the brain still sees the market's headlines.

### The cage (`src/cage.ts`, `src/config.ts`)

New limits (confirmed by the owner on 2026-12-05):

| Limit | Today | New |
| --- | --- | --- |
| Positions (`MAX_TICKERS`) | 5 | 8 |
| Weight per ticker (`MAX_WEIGHT`) | 20% | 15% |
| Weight per sector (`MAX_SECTOR_WEIGHT`, new) | none | 35% |
| Orders per day (`MAX_TRADES_PER_DAY`) | 6 | 10 |

How the sector cap works:
- A buy that would push its sector's market value (held + pending buys + this buy, at latest prices) above 35% of equity is **trimmed** to fit, in whole shares, the same way the 1% risk rule trims. When nothing fits, the buy is **rejected** with the reason.
- `broad`, `gold` and `bonds` each count as their own sector. A sector ETF counts in its sector, so XLK plus NVDA share technology's 35%.
- Sells are never limited by the sector cap.
- Existing positions above a new cap (the 15% weight, for example) are **not** force-sold. Only new buys must fit.
- *(My call)* Sells earlier in the same run free sector room for later buys, the same way they already free a position slot. Rotating NVDA into AMD in one run must work when technology is near the cap.
- *(My call)* The 15% per-ticker cap **trims** a buy to fit instead of rejecting it, like the risk and sector rules. Order of checks for a buy: risk trim (1%), ticker weight trim (15%), sector trim (35%), cash. The brain sees the reason of the rule that bit last.
- *(My call)* A sell of a held ticker that is no longer in `UNIVERSE` is allowed ("held or in universe" for sells; buys must be in the universe). Such a ticker still gets its row and full detail as a held ticker, with sector `other`. Editing the list never traps a position.

### Data fetching (`src/run.ts`)

- Latest prices and a year of daily bars for all 69 tickers, as today but with the bigger list. Stop distances are computed for all of them, so the cage can size a buy outside the shortlist.
- The latest-price call (IEX) can miss thinly traded names. A ticker with no price can't be bought this run (the cage already rejects a buy without a price), and its row shows no price.

### Dashboard

The rules panel shows the universe as a count with the sectors and their tickers in a collapsible list, instead of one 72-symbol line. Positions show their sector. The new limits (sector cap) appear with the others.

### Tests

- The screen: ranking, the down-trend penalty, missing data, held tickers always included, shortlist size.
- The cage: a sector-cap trim, a reject when nothing fits, ETF and stock sharing a sector, sells not limited, existing overweight not force-sold.
- The prompt: every universe ticker appears in the table, only shortlisted and held tickers get full detail, and a size guard.

*(My call)* The new sections, `universeTable` and `shortlist`, are written compactly (one line per ticker, no pretty-printed JSON). The size guard covers those two sections together: under 12k characters for 69 tickers and a shortlist of 15 plus 8 held, with fixture data. The rest of the state (account, positions, news) keeps its current format; news is bounded by `NEWS_MAX_ITEMS` and the 300-character summaries.
- The fake broker fixtures gain bars and prices for enough tickers to exercise the screen. They don't need all 69.

## Left to the builder

- Exact compact-row format, field names and sort order inside the prompt.
- How sectors are stored (a table in `config.ts` is the expectation).
- Fixture design for the fake broker.
- Whether to log the shortlist in the baton and the Telegram report (suggested: one line in the report, "Shortlist: …").

## Rollout

One PR. It changes how the bot trades (universe and cage), so it's a v0.3.0 candidate, released only with the owner's OK. After it merges, watch the first live runs for the prompt size, the brain's run time against the 180 s timeout, and whether the brain ever looks outside the shortlist.
