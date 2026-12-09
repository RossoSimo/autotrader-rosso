# AutoTrader Rosso

[![CI](https://github.com/RossoSimo/autotrader-rosso/actions/workflows/ci.yml/badge.svg)](https://github.com/RossoSimo/autotrader-rosso/actions/workflows/ci.yml)
[![Deploy](https://github.com/RossoSimo/autotrader-rosso/actions/workflows/deploy.yml/badge.svg)](https://github.com/RossoSimo/autotrader-rosso/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/bun-1.4.4-f9f1e1?logo=bun&logoColor=black)](https://bun.sh)
[![Paper trading only](https://img.shields.io/badge/trading-paper%20only-orange)](#safety)

An experimental trading bot that runs on its own four times a day: **Claude decides, hard-coded risk rules dispose, an Alpaca _paper_ account executes**, and a Telegram message tells you exactly what happened.

Its goal is to **beat SPY by trading**: every trade carries a thesis (the edge it expects, a horizon, what would prove it wrong), is scored afterwards against SPY, and the whole account is measured against SPY bought and held from the bot's live start, on the dashboard and in every report.

> [!WARNING]
> This is an experiment, not financial advice. It trades **paper money only** and refuses to start against a live endpoint. Decisions come from an AI model, and AI can be wrong. Use it at your own risk.

**Live dashboard:** [autotrader.simonerosso.com](https://autotrader.simonerosso.com)

![The dashboard: today's runs on a timeline, account equity and P&L, and open positions with their stops](docs/dashboard.png)

## How a run works

Every run is a fresh process with no memory. It rebuilds its context from Alpaca (the truth about the money) and the **baton** (a note the previous run left about its intentions).

```
 scheduler (09:00 · 15:40 · 18:30 · 21:40 Rome)
     │
     ▼
 lock ──► stale lock? reconcile with Alpaca + alert
     │
     ▼
 baton + account + signals + vs SPY + news ──► brain (claude -p, fixed JSON schema)
                                                    │ proposes orders
                                                    ▼
                                                  cage (risk rules in code)
                                                    │ admits / trims / rejects
                                                    ▼
                                        Alpaca paper API (deterministic order ids)
                                                    │
                                                    ▼
                          protective stops ──► new baton (atomic) ──► Telegram report ──► unlock
```

| Time (Rome) | Run | What it does |
| --- | --- | --- |
| 09:00 | briefing | reads the account and sets the plan, no orders |
| 15:40 | opening | enters or adjusts positions |
| 18:30 | mid-session | acts on what changed since the open |
| 21:40 | closing | decides what to carry overnight and writes the report |

The three trading runs follow New York time (09:40, 12:30, 15:40 ET), so they shift by an hour in Rome during the weeks when Europe and the US change clocks on different dates.

## Safety

The model proposes; the code disposes. These rules live in the code, not in the prompt:

- **Paper only.** The Alpaca paper endpoint is hard-coded, and a live endpoint makes the program refuse to start.
- **Never the same order twice.** Each order has a deterministic id (`2026-09-24-1540-SPY-buy`), and a run that died halfway is reconciled before anything new is sent.
- **The cage.** A fixed universe of 69 tickers in 14 groups, listed in `src/config.ts`. At most 8 positions, 15% of equity each and 35% per sector (bigger buys are trimmed to fit), at most 1% of equity at risk per trade, no new buys after a −3% day, at most 10 orders a day, no shorts, no leverage. A held ticker that leaves the list can still be sold.
- **Stops held at Alpaca.** Every position has a good-till-cancelled stop sized from its volatility (3 × ATR, between 4% and 15%) below the higher of cost and the last price, so it trails a winner up. It is never lowered, and fires between runs too.
- **Secrets never leak.** Keys live in the git-ignored `secrets.ts` and are redacted from logs, messages and the dashboard.

The full specification the bot was built from is in [CONTRACT.md](CONTRACT.md).

## Quick start

You need [Bun](https://bun.sh) 1.4.4 or later.

```sh
git clone https://github.com/RossoSimo/autotrader-rosso.git
cd autotrader-rosso
bun install          # dev tooling only; the bot has no runtime dependencies

# Try everything offline with the fake broker and fake brain
bun run status --fake
bun run once --fake --slot 15:40 --force
bun run dashboard --fake   # http://127.0.0.1:4173
```

To run it for real (still paper):

1. Copy `secrets.example.ts` to `secrets.ts` and fill in your [Alpaca paper](https://alpaca.markets) keys and, optionally, a Telegram bot token and chat id.
2. Install [Claude Code](https://claude.com/claude-code) and log in: the brain runs `claude -p` with your subscription.
3. Start the scheduler with `bun run schedule`. Only one scheduler may run against a paper account at a time.

| Command | What it does |
| --- | --- |
| `bun run schedule` | checks the clock every 30 s and launches the run that is due |
| `bun run once [--slot HH:MM] [--force]` | runs today's latest slot now (or the one given) |
| `bun run status` | prints the lock, the last baton and the account |
| `bun run dashboard [--port N]` | serves the read-only dashboard on localhost |

Add `--fake` to any command to use the fake broker and brain. Fake runs keep their account in `state/fake-broker.json` but share the baton and lock with real runs, so don't mix the two in the same checkout.

## Deployment

The bot runs in Docker on a home server: each released version (a `vX.Y.Z` tag) is tested on GitHub, then a self-hosted runner rebuilds the image and restarts the containers. Merging to `main` deploys nothing until the next release. The dashboard is published through a Cloudflare Tunnel. See [DEPLOY.md](DEPLOY.md).

## Development

```sh
bun test               # the full suite, with the fake broker and brain
bun run test:coverage  # the same, with a coverage report
bun run typecheck      # tsc, no emit
```

```
src/
  cli.ts          commands: schedule, once, status, dashboard
  run.ts          one run, start to finish
  cage.ts         risk rules applied to the brain's orders
  stops.ts        volatility-sized, trailing stop levels
  signals.ts      trend, momentum and risk figures from daily bars
  benchmark.ts    the account against SPY bought and held
  scorecard.ts    the brain's past decisions scored against SPY
  protect.ts      placing and resizing stops at Alpaca
  lock.ts         run lock and crash recovery
  baton.ts        the note passed between runs
  slots.ts        schedule and missed-run detection
  brain/          Claude (headless) and a fake brain
  broker/         Alpaca paper API and a fake broker
  dashboard/      read-only HTTP server and its state
dashboard/        the dashboard's static front end
tests/            bun test suites
```

Contributions and ideas are welcome. Open an issue first for anything bigger than a small fix.

## Project notes

- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- [docs/JOURNAL.md](docs/JOURNAL.md): the project diary
- [SECURITY.md](SECURITY.md): how to report a vulnerability

Inspired by [Giuseppe Castagna's videos](https://www.youtube.com/@gcastagna).

## License

[MIT](LICENSE) © 2026 Simone Rosso
