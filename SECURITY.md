# Security policy

AutoTrader Rosso trades a paper account only, but it holds broker and Telegram credentials and serves a public, read-only dashboard. Reports are welcome.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through [GitHub's private vulnerability reporting](https://github.com/RossoSimo/autotrader-rosso/security/advisories/new).

Include what you found, how to reproduce it, and what an attacker could do with it. You should hear back within a week. This is a hobby project, so there is no bug bounty.

## In scope

- Anything that could leak secrets (`secrets.ts`, the Claude token) through logs, Telegram messages, the dashboard or its API
- Ways to make the bot place orders it shouldn't: bypassing the cage, the paper-only check, or order de-duplication
- Prompt injection through news headlines that changes what the bot does
- Anything that lets pull request code reach the self-hosted deploy runner
- Write access, path traversal or denial of service against the public dashboard

## Supported versions

Only the latest commit on `main` is supported.
