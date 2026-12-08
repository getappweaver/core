# AppWeaver Alpine Docker Setup

The Alpine image is a reduced runtime for managed hosting. It includes Bun,
OpenCode, ngit, Piper, Git, SSH tooling, and a prebuilt AppWeaver installation
(locked dependencies and built UI). It intentionally does not include
Chromium, Playwright browsers, a desktop environment, or VNC. Use
the existing [`Dockerfile`](Dockerfile) and [`DOCKER.md`](DOCKER.md) when those
features are required.

## Build and Run

Build from a clean checkout, supplying its full 40-character commit SHA:

```bash
docker build --platform linux/amd64 -f Dockerfile.alpine \
  --build-arg APPWEAVER_GIT_SHA="$(git rev-parse --verify 'HEAD^{commit}')" \
  -t appweaver-alpine .
```

The selected commit must already be available from the configured remote.
Application source is fetched at image build time, not copied from the local
build context: uncommitted local application changes are not included in that
checkout. Commit and make the intended source available on the remote before
building an image for deployment.

To publish an image, go to **Actions → Container → Run workflow** and select the
pushed branch or release tag to build. Pushes, tags, and pull requests do not
trigger this workflow automatically. The workflow publishes to GHCR, passing
its checked-out commit as `APPWEAVER_GIT_SHA` and setting the OCI revision label
to the same commit. The image fetches that commit, installs with
`bun install --frozen-lockfile`, and builds the UI under `/opt/appweaver-seed`.
The SHA must be fetchable from the build argument
`APPWEAVER_REPO_URL` (default `https://github.com/getappweaver/core.git`). The build
argument `APPWEAVER_UPDATE_BRANCH` defaults to `main`; the seed starts at the exact
build SHA on a local branch tracking that remote branch, with full update ancestry.

For managed deployments, pin the image by digest as well: the digest fixes the
initial runtime and application seed. After `/bot update`, the persistent
installation can run a newer revision than the image's seed.
Obtain the published `sha256:…` digest from the successful workflow's Docker
build-and-push step. Verify the exact artifact before updating a managed catalog:

```bash
docker buildx imagetools inspect 'ghcr.io/getappweaver/core@sha256:<verified-digest>'
```

Confirm the artifact contains `linux/amd64` and the workflow's source SHA matches
the intended seed. Use the published image digest, not the Git SHA or a moving tag,
in the catalog's `image:` field.

Do not override `APPWEAVER_GIT_SHA` to select another release at runtime; build/use
the matching image. An OCI label alone does not identify an updated installation.

Run with a persistent volume (replace the digest placeholder):

```bash
docker volume create appweaver-data
docker run -d \
  --name appweaver-alpine \
  --restart unless-stopped \
  --platform linux/amd64 --read-only --tmpfs /tmp:rw,nosuid,nodev \
  -p 127.0.0.1:5551:5551 \
  -v appweaver-data:/workspace \
  ghcr.io/getappweaver/core@sha256:<verified-digest>
```

The image runs as UID/GID 1000; provision volume/bind-mount ownership accordingly.
Mount the persistent volume at **`/workspace`**, the parent workspace where users
keep their files and parent-scoped configuration. The image starts there and the
non-root entrypoint creates/enters `/workspace/appweaver` for the installation,
plugins and core data. A fresh installation copies the prepared seed from the image
through a staging directory; no Git fetch, npm registry, install, or UI build is
needed. The rest of the container root stays read-only; `/tmp` is temporary.

Both workspace targets retain their normal meaning: `parent` is `/workspace` and
`appweaver` is `/workspace/appweaver`. Parent configuration such as `.appweaver/`,
`.opencode/` and `opencode.json` is writable and survives container replacement,
along with user files. HOME/XDG state stays under `appweaver/.data/` in that volume.

On **every container start**, the entrypoint verifies the image seed SHA and checks
that the installed core is a Git root on an attached branch with no staged or
unstaged tracked changes. It logs both seed and installed SHAs. The installed SHA
may differ after an explicit update. The start runner skips install and build when
`.appweaver/prepared-commit` matches `HEAD`, including on internal bot restarts.
The fresh seed already has that marker. A missing or mismatched marker triggers
preparation before startup, which may need registry access.
Nonempty incomplete installation directories are refused. A failed seed copy
leaves its staging directory for inspection. Existing source/data is never
automatically reset, cleaned, upgraded, or replaced by the seed.

The check covers tracked core files, including dependency manifests and
lockfiles. It leaves untracked/ignored runtime files alone, including
`plugins.json`, generated registrations, installed plugins, credentials, and
databases. The tracked `generated/plugins/index.ts` stub remains checked; runtime
generation writes the separate ignored `generated/plugins.ts`. Independently
installed plugin code and other untracked files are outside this source check,
so this is not a verification of every executable file in the workspace.

## Networking

Basic startup uses TCP 5551 without host networking or elevated privileges.
The image does not block UDP, and `EXPOSE` is not a firewall. The optional FIPS
plugin requires UDP egress and working NAT traversal. Docker bridge
NAT and VPS/provider firewalls can affect peer reachability; successful STUN
discovery does not guarantee hole punching. The current FIPS transport binds
dynamic UDP ports, so publishing one arbitrary fixed UDP port is insufficient.

The setup page is an admin interface. Bind port 5551 to loopback unless a trusted
TLS reverse proxy protects it. API-key and device-code OpenCode providers work
without additional ports. Providers that require a browser callback to localhost
need a separate tunnel and are not suitable for managed deployments without one.

### Android Companion over FIPS

The x86-64 Alpine image includes OpenSSL and the upstream FIPS control client
(`fipsctl`). For self-managed Docker, run the upstream `fips` daemon separately:

1. Give only the daemon `/dev/net/tun` and `NET_ADMIN`. Persist its active
   configuration and identity in daemon-owned storage. If needed for LAN
   reachability, publish the daemon's configured UDP transport port on the
   container that owns the network namespace.
2. Share that network namespace with AppWeaver (for example,
   `--network container:<fips-container>`), so it can bind HTTPS on the FIPS
   mesh address. Share the control-socket directory with AppWeaver and give
   its runtime UID permission to connect. Keep the daemon's private identity
   files out of the AppWeaver container. Run `fipsctl show status` and
   `fipsctl show transports` inside AppWeaver to verify access.
3. Keep the owner web UI reachable through a trusted HTTPS proxy or local
   loopback forwarding. In authenticated **Setup → FIPS for Android Companion**,
   turn on **Enable Android Companion**, then restart the AppWeaver container.
   Use **Account menu → Android App → Generate pairing QR** and follow the
   [Android pairing guide](apps/android/README.md). Do not publish the Companion
   HTTPS listener on the host; the phone reaches it over FIPS.

This setup requires a host that can provision the daemon and shared namespace.
The proposed LNVPS managed catalog entry uses web ingress and does not
provision a FIPS sidecar. See the
[Alpine Companion probe](apps/android/DEVELOPMENT.md#alpine-companion-listener-probe)
for the local Docker validation.

## Updates and Persistent State

Before updating, stop the application and all other volume writers, then back up
the **whole `/workspace` volume**, including parent-level user files/configuration,
the `appweaver/` installation, dotfiles, permissions, and SQLite databases with
their WAL/SHM/journal sidecars. Do not copy live SQLite files independently; online
backups require SQLite backup APIs and coordinated non-database state snapshots.
Paths below are relative to `/workspace/appweaver`; also preserve the parent
workspace's configuration and user files:

- `.env`, original encryption key material, and externally supplied secrets such
  as `BOT_KEY`, so stored secrets remain decryptable.
- Core databases, `plugins.json`, and all installed plugin configuration/data.
  The core database holds Android Companion's linked-device registry and
  settings. Preserve `.appweaver/companion-tls/` for the Companion TLS key and
  certificate. Back up the upstream daemon's active configuration and private
  identity separately, including `fips.key` if used; they are outside the
  AppWeaver volume.
- If installed, keep `plugins/fips/db.sqlite` and its sidecars for the separate
  FIPS plugin's identity, pairings, peers, and relay settings.
- `.data/` HOME/XDG credentials/configuration, `.appweaver/`, `.opencode/`, and any
  other workspace data or external mounts.

**Old volume layout:** a volume previously mounted at `/workspace/appweaver` has
installation files at its root. Do not simply remount it at `/workspace`: first
stop all writers, back it up, and prepare a new parent-layout volume with the
entire old volume restored under `appweaver/` (including `.git`, `.env`, databases,
sidecars, plugins and `.data`). Preserve ownership and permissions and any existing
parent assets separately. Startup refuses a detected legacy root installation;
it does not migrate data. This layout requires the updated Alpine image entrypoint,
not the previously published 14.27.4 image.

`/bot update` fast-forwards the installation's configured upstream, installs locked
dependencies, and rebuilds the UI even if only UI source changed. It records
successful preparation before requesting a bot restart. A failed install/build
does not request a restart; retry `/bot update` to repair an already-pulled revision.
Preparation is in place and does not roll back source or generated files on failure.
See the [runtime preparation contract and progress](docs/RUNTIME_PREPARATION.md).

A new image does not overwrite an existing checkout or its updated dependencies/UI.
The marker tracks only the commit. If its Bun/platform changes require preparation,
or to restore deleted artifacts or change UI build mode, stop the app and run
`bun run runtime:prepare` in the installation using the new image before starting
normally. This maintenance operation needs registry access when packages are missing.
For an older detached installation, configure a local branch at its current commit
and a trusted remote upstream first; do not switch blindly to the remote tip.
Fetch enough history to fast-forward the old shallow checkout to a revision that
includes `runtime:prepare` before starting; the published 14.27.4 source does not.
Preserve local edits and runtime data; never force checkout/reset/clean as part of
migration.

Database migrations can prevent source-only rollback. Retain the old image digest,
installed-source SHA, and pre-upgrade snapshot; restore the complete snapshot with
all writers stopped if rollback requires it. Restoring a snapshot loses subsequent
writes.
