# Alpine Setup

The setup script bootstraps Bash when necessary, installs AppWeaver's system and
user dependencies, downloads the default Piper voice, installs the project
packages, and configures Caddy using the machine's reverse DNS hostname.

Before running it, ensure:
- Preserve `/var/lib/caddy` between reinstalls (see [Backup Caddy certificates](#backup-caddy-certificates)). It contains the ACME account and issued certificates. Good for rate limits.
- The current user can run `doas` commands, or run the script as root.
- The server has a reverse DNS record pointing to its public IPv4 address.
- Inbound TCP ports 80 and 443 are open.

## Backup Caddy certificates

Caddy stores its ACME account and TLS certificates under `/var/lib/caddy/`.
Back this up before reinstalling the server or moving to a new machine to avoid
Let's Encrypt rate limits.

On the Alpine server, create an archive:

```bash
doas tar czf /tmp/caddy-backup.tgz -C /var/lib caddy
doas chown "$(id -un):$(id -gn)" /tmp/caddy-backup.tgz
```

From your local machine, download it with `scp`:

```bash
scp -i ~/.ssh/lnvps_ed25519 \
  alpine@<reverse-dns-hostname>:/tmp/caddy-backup.tgz \
  ~/backups/caddy-backup.tgz
```

To restore after a reinstall, upload the archive and extract it before running
the setup script:

```bash
scp -i ~/.ssh/lnvps_ed25519 \
  ~/backups/caddy-backup.tgz \
  alpine@<reverse-dns-hostname>:/tmp/caddy-backup.tgz

doas tar xzf /tmp/caddy-backup.tgz -C /var/lib
doas chown -R caddy:caddy /var/lib/caddy
```

## Install

Run these commands on a fresh Alpine Linux server:

```bash
doas apk add git
mkdir my-workspace && cd my-workspace
git clone --depth=1 https://github.com/getappweaver/core.git appweaver
cd appweaver
./scripts/alpine-setup.sh
```

The script is safe to rerun. It updates existing AppWeaver settings instead of
adding duplicate entries to `.env` or `~/.profile`.

## OpenCode Authentication

The setup script configures the Alpine SSH server to allow OpenCode's browser
authentication callback on port 1455. Before starting AppWeaver, run this in a
separate terminal on your local machine:

```bash
ssh -i ~/.ssh/lnvps_ed25519 \
  -o ExitOnForwardFailure=yes \
  -N \
  -L 127.0.0.1:1455:127.0.0.1:1455 \
  alpine@<reverse-dns-hostname>
```

Keep this command running until authentication finishes.

## Run

Back in the Alpine SSH session, start AppWeaver inside a persistent tmux session so it keeps running even after you disconnect or close your laptop:

```bash
. "$HOME/.profile"
bun run start:tmux -- --host 127.0.0.1
```

- **Detach:** Press `Ctrl+B`, release, then press `D`. You can now safely disconnect SSH.
- **Reattach:** Run `bun run start:tmux attach` (or `tmux attach -t appweaver`).
- **Stop:** Run `bun run start:tmux stop` (or stop it from inside the tmux session with `Ctrl+C`).

Alternatively, to run in the foreground without tmux:

```bash
. "$HOME/.profile"
bun run scripts/run-start.ts --host 127.0.0.1
```

## Setup

Open the HTTPS setup URL printed by AppWeaver. OpenCode authentication is
handled by the setup page.

```text
https://<reverse-dns-hostname>/setup?secret=<generated-secret>
```

## Optional: Android Companion over FIPS

The setup script leaves FIPS installation to the host administrator. If you
already have a working FIPS daemon, reuse it and preserve its identity.

1. Install OpenSSL with `doas apk add openssl`. Install the upstream `fips`
   daemon and `fipsctl` for your CPU architecture and Alpine's musl runtime.
   Start with [Learn FIPS](https://learn.fips.network/lessons/13-try-it) and
   choose a compatible build from the
   [upstream releases](https://github.com/jmcorgan/fips/releases). The OpenWrt
   `.apk` used by the [Alpine container build](../ALPINE_DOCKER.md#android-companion-over-fips)
   is a source for the control binary, not an Alpine service installer.
2. Start the daemon with an active TUN interface and persistent identity. From
   the account that runs AppWeaver, run `fipsctl show status` and
   `fipsctl show transports` to check that it can use the control socket and
   that the expected transport is listening. Back up the active FIPS config
   and its private identity (`fips.key` or an inline key) with their permissions
   intact.
3. In the authenticated AppWeaver UI, go to **Setup → FIPS for Android Companion**,
   turn on **Enable Android Companion**, then restart AppWeaver manually. Open
   **Account menu → Android App → Generate pairing QR** and follow the
   [Android pairing guide](../apps/android/README.md).

The phone connects to a separate mesh-only HTTPS listener. The Caddy HTTPS
site remains the owner web interface; do not proxy or expose the Companion
listener publicly. For cellular access, FIPS needs working direct UDP or a
reachable transit peer. Turn off Wi-Fi on the phone, tap **Connect**, and check
the connection history to see which path worked.
