# Changelog

All notable changes to this project are documented here.
Entries are written when a release is cut (see [AGENTS.md](AGENTS.md#releases)), not with every PR.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/RossoSimo/autotrader-rosso/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/RossoSimo/autotrader-rosso/releases/tag/v0.1.0
