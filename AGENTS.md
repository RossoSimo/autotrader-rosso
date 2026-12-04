# Instructions for agents

## Releases

This project is a self-hosted bot, not a library: every merge to `main` deploys automatically, so a release is a **milestone marker**, not a way to ship code. Releases are made **only for big changes**, and only when the owner asks for one.

### When to release

Release (only after the owner agrees) when a change alters **what the bot does or how it trades**, for example:

- a new strategy, brain prompt overhaul, or a different model
- changes to the cage, stops, the universe or the schedule
- a new major feature (a new dashboard section, a new notification channel)
- a breaking change in deployment (new required secret, new server setup step)

Do **not** release for bug fixes, refactors, docs, tests, CI or dependency bumps. Those ship with the next big release. If you think a change qualifies, suggest a release to the owner; never cut one on your own.

### Version numbers

Semantic versioning, still in `0.x`:

- `0.MINOR.0` for a big change (the normal case): `0.1.0` → `0.2.0`
- `0.x.PATCH` only if the owner asks to mark an important fix on its own
- `1.0.0` only when the owner decides the project is stable

### How to release

1. Make sure everything for the release is merged into `main` and CI is green.
2. On a branch from `main`, in one PR titled `Release vX.Y.Z`:
   - In `CHANGELOG.md`, add a `## [X.Y.Z] - YYYY-MM-DD` section above the previous one. Write it from the PRs merged since the last tag (`git log vPREV..origin/main --merges --oneline`), grouped under `### Added`, `### Changed`, `### Fixed`, `### Removed`. Describe changes for a reader, not commit by commit.
   - Update the compare links at the bottom of `CHANGELOG.md`:
     `[Unreleased]: .../compare/vX.Y.Z...HEAD` and `[X.Y.Z]: .../releases/tag/vX.Y.Z`.
   - Set `"version"` in `package.json` to `X.Y.Z`.
3. After the owner merges that PR, tag the merge commit and publish the release, using that version's CHANGELOG section as the notes:
   ```sh
   git fetch origin
   git tag -a vX.Y.Z <merge-commit-sha> -m "vX.Y.Z: <one-line summary>"
   git push origin vX.Y.Z
   gh release create vX.Y.Z --verify-tag --title "vX.Y.Z" --notes-file <notes.md> --latest
   ```
   End the notes with the disclaimer line `> Experimental, paper trading only. Not financial advice.` and the dashboard link.
4. Never move or delete a published tag. If a release is wrong, fix it in a new patch release.

`main` is protected: changes go through pull requests, and agents never merge them. The owner does.
