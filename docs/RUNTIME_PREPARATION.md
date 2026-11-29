# Prepared runtime and updates

Normal production starts reuse dependencies and `web/dist`. Explicit core updates
run `bun install --frozen-lockfile` and rebuild the UI before requesting a restart.
Development's `bun run watch` continues to use Vite.

## Preparation contract

`bun run runtime:prepare` installs locked dependencies and builds the UI (unless
`START_WEB_UI=0`). It removes the old marker before preparing and atomically
writes the full Git `HEAD` to `.appweaver/prepared-commit` only after success.
`bun run start` skips preparation when the marker matches `HEAD`, including on
internal bot restarts. A missing marker or different commit triggers preparation
before the bot launches. Native and Alpine installations use the same rule.

The marker does not track uncommitted edits, missing artifacts, Bun/platform
changes, or build-mode changes. If you intentionally change any of these, run
`bun run runtime:prepare` explicitly with the desired settings.

Core updates install and build if the new commit is not already prepared. A retry
also prepares an already-pulled but unprepared revision, so a failed build is
recoverable without another upstream commit. Failures do not request a restart
or mark readiness.
Updates happen in place; failed preparation does not roll back source, dependencies,
or partially written UI output. Concurrent core update requests share one operation.

## Alpine seed

The image contains an exact-commit, prepared Git installation outside the volume
at `/opt/appweaver-seed`. First startup copies it into an empty
`/workspace/appweaver`; later startups preserve that writable installation.
The seed tracks the configured update branch but starts at the image's build SHA.
The image digest/SHA identify the initial seed, not the revision after `/bot update`.
The copied commit marker is what lets a fresh Alpine volume skip installation and
building, just as any other prepared checkout does.
See [Alpine storage and deployment](../ALPINE_DOCKER.md).

## Implementation progress

- [x] Simplify readiness to a single prepared Git commit for native and Alpine starts.
- [x] Use the same preparation for core updates and retries.
- [x] Retain the prebuilt, branch-tracking Alpine seed without a separate startup mode.
- [x] Update documentation and run targeted ESLint, Bash syntax and Dockerfile checks.
- [x] Update the Alpine Piper pin and verify APK resolution and voice synthesis in the image build.
- [x] Build and publish the Alpine image in the [manual workflow](https://github.com/getappweaver/core/actions/runs/46300891846).
- [x] Verify fresh startup, restart, and container replacement locally with the published image.
- [ ] Verify an explicit `/bot update` with the published image.
- [ ] Update the LNVPS catalog digest and verify startup on LNVPS storage and ingress.

On Docker Desktop, the published AppWeaver 14.29.1 image (`bd613779`) reached
`/api/health` in 28.32 s on a fresh volume, 9.24 s starting the same container
after stopping it, and 11.02 s on a replacement with the same volume. These
single-run measurements exclude image download. The check used `linux/amd64`,
UID/GID 1000, a read-only root filesystem, all capabilities dropped, no network,
1 CPU, 2 GiB RAM, and a 256 MiB `/tmp`. No startup installed dependencies or
built the UI. Both workspace configurations were created and a parent workspace
file survived replacement. These timings are not measurements from an LNVPS node.
