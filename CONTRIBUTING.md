# Contributing

## Setup

After cloning, run this once to enable the version bump hook:

```bash
bun run contrib:setup
```

This sets the repo’s `core.hooksPath` to `scripts`, so the `prepare-commit-msg` and `post-commit` hooks run. The version flag check cannot be bypassed with `git commit --no-verify`.

## Reproducing data-dependent bugs

If a bug shows up in your workspace but the existing tests pass, replay the
state that triggered it. A Todo trophy bug, for example, only appeared when a
saved branch winner was still active but awaiting a re-pick. A fixture with
only confirmed winners couldn't reproduce it.

1. **Describe the mismatch.** Record the steps, expected and actual behavior,
   and the relevant settings or view filters. For a UI issue, note whether it
   also happens after a fresh load or only after an in-place update.
2. **Replay a local snapshot.** With the workspace owner's permission, read the
   affected data without modifying the live store. Point an existing test
   helper or a focused check at a consistent snapshot. For SQLite with WAL
   enabled, use SQLite's snapshot or backup facilities so committed WAL data
   is included. If replaying the action writes data, use a disposable writable
   copy of the snapshot.
3. **Find the first wrong result.** Compare the stored state, the server's
   response, and what the client applies. For fragment-based UIs, inspect the
   initial payload and the fragment fetched after the action. If both are
   correct but the visible UI is wrong, check the live client path.
4. **Turn the failure into a regression.** Keep only the relationships and
   state needed to reproduce it. Build a synthetic fixture, confirm it fails
   before the fix, then run the regression and replay the original snapshot
   again to confirm the fix.

If you're reporting the bug, share the reproduction steps and a sanitized
example that preserves the relevant relationships. Keep local snapshots,
credentials, private messages, and identifying data out of issues and commits.

## Versioning

This project uses [Semantic Versioning](https://semver.org/).

| Increment | Use when |
|-----------|----------|
| **PATCH** (x.y.Z) | Bug fixes, small improvements |
| **MINOR** (x.Y.0) | New features, backward-compatible changes |
| **MAJOR** (X.0.0) | Breaking changes |

### Making a Release Commit

When merging a PR or releasing, include a version bump flag in your commit message:

```bash
git commit -m "fix: bug fix --patch"   # bumps patch (e.g., 1.0.0 → 1.0.1)
git commit -m "feat: new feature --minor"   # bumps minor (e.g., 1.0.0 → 1.1.0)
git commit -m "chore: breaking change --major" # bumps major (e.g., 1.0.0 → 2.0.0)
```

After the hook amends the commit with the new version, it **creates an annotated git tag** `vX.Y.Z` (skipped if that tag already exists), **regenerates `CHANGELOG.md`** from tags, and **amends the commit again** so the changelog is included. If a new tag was created, it is **moved** to the final amended commit so it still points at the release. Patch, minor, and major bumps follow the same flow.

To rewrite `CHANGELOG.md` from tags only (e.g. after fixing tags by hand), you can run:

```bash
bun run release:changelog
```

## For Users: Understanding Bot Updates

When updating the bot, check the version bump to understand the impact:

- **PATCH bump** (e.g., 1.0.0 → 1.0.1): Bug fixes, no breaking changes. Safe to update.
- **MINOR bump** (e.g., 1.0.0 → 1.1.0): New features, backward-compatible. Safe to update.
- **MAJOR bump** (e.g., 1.0.0 → 2.0.0): Breaking changes. Review release notes before updating.

Check the current version in `package.json`.

## Plugins (separate Git repo under `plugins/<alias>/`)

If you use a **nested** Git repo for a plugin (for example `git init` in `plugins/todo` so you can tag releases separately), you can reuse the **same** hook scripts as the core repo—no need to copy `prepare-commit-msg` / `post-commit` into the plugin folder.

From the plugin directory (repository root of that plugin), run once to point Git at the parent AppWeaver `scripts` directory (same hooks as the core repo):

```bash
bun run contrib:setup
```

Use the same commit messages as above (`--patch` / `--minor` / `--major`). The hooks bump **`package.json` in that plugin’s work tree**, not the AppWeaver root.

If the plugin is cloned **standalone** (not inside an AppWeaver checkout), copy the `scripts/` hook files from this repo or set `core.hooksPath` to an absolute path to your AppWeaver `scripts` directory on that machine.

### Coordinating core and plugin changes

When a plugin starts relying on a new or changed core API, commit the core
change first. Once the release hooks finish, read the resulting core version
from the root `package.json` and update `appweaver.coreApiVersion` in the
plugin's `package.json` so the range starts at the first core version that
supports the plugin. Include that metadata change in the plugin commit. For
example, if core `15.25.1` first provides the required API, use `^15.25.1`
when later `15.x` versions are compatible.

If a plugin still works with the core versions it already declares, keep its
`coreApiVersion` unchanged, even when a related core change ships alongside it.

## For Developers: Using ngit-helper.sh

This project uses [ngit](https://gitworkshop.dev/danconwaydev.com/ngit) for Git workflow. The `ngit-helper.sh` script provides a workflow helper for ngit.

```bash
./ngit-helper.sh
```

This script provides a workflow helper for ngit.
