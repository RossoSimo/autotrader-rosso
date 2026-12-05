# Changelog

All notable changes to this project are documented here.
Entries are written when a release is cut (see [AGENTS.md](AGENTS.md#releases)), not with every PR.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-05

The bot now trades to beat the index: it is measured against SPY, decides from signals computed in code, writes a thesis for every trade and sees how its past trades did.

### Added

- Measurement against the index: the account against putting the same money in SPY and holding it, dividends included, from the live start on 2026-11-30. The brain, the Telegram report and a new "Against the index" chart on the dashboard all show it.
- Signals computed from a year of daily bars for each ticker: 1, 3, 6 and 12-month returns, 12-1 momentum and its rank, distance to the 50 and 200-day averages, trend, volatility, distance from the year's high, return relative to SPY, and the market regime.
- A thesis for every order: the expected edge over SPY, a horizon in days, an invalidation condition and a confidence.
- A scorecard of the bot's past trades, each compared with SPY over the same days, given to the brain as feedback.

### Changed

- The prompt frames the brain as an active trader whose trades have to beat what the money would earn in SPY, using signals over headlines and holding cash only on purpose.
- Stops trail the higher of the cost and the last price, still never lowered, and sit 3 × ATR away, between 4% and 15% (was 2.5 × ATR, between 2% and 10%).
- Daily bars are adjusted for dividends as well as splits, so returns are total returns.

### Fixed

- When the brain fails, the alert gives the real reason (for example that Claude Code is logged out on the server) and escalates from the second failure in a row.

## [0.1.0] - 2026-12-04

The first tagged release.

### Added

- Autonomous paper-trading runs at four fixed times a day, with the brain in headless Claude Code and a fixed JSON schema.
- The cage: a fixed universe, position limits, 1% risk per trade, a daily loss limit, a daily order cap, no shorts or leverage.
- Volatility-sized protective stops held at Alpaca, never lowered.
- Crash recovery through a run lock with reconciliation, deterministic order ids, and missed-run alerts.
- Alpaca news headlines given to the brain as third-party data.
- Telegram reports and alerts, with secrets redacted.
- A fake broker and fake brain (`--fake`) and a test suite that runs on them.
- A read-only dashboard, served publicly through a Cloudflare Tunnel.
- A Docker image, CI on GitHub-hosted runners, and deployment to a home server through a self-hosted runner.
- Exclusive takeover of a dead run's lock.
- Type checking and coverage in CI, Dependabot, and project docs: README, license, security policy, templates.

[Unreleased]: https://github.com/RossoSimo/autotrader-rosso/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/RossoSimo/autotrader-rosso/releases/tag/v0.2.0
[0.1.0]: https://github.com/RossoSimo/autotrader-rosso/releases/tag/v0.1.0
