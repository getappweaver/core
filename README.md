<h1 align="center">
  <a href="https://getappweaver.com">
    <img src="https://getappweaver.com/appweaver-logo-accent.svg" alt="" height="48" valign="middle" />
    AppWeaver
  </a>
</h1>

<p align="center">
  <a href="https://deepwiki.com/getappweaver/core"><img src="https://getappweaver.com/deepwiki-badge.svg" alt="Ask DeepWiki" /></a>
</p>

Open-source app hub for running AI-powered tools from a project or workspace folder you control.

## What It Does

- Install AppWeaver into a project or workspace folder and add the apps you want.
- Use focused tools through the web interface, web chat, local terminal input, or your favourite Nostr chat app.
- Run AI tasks with OpenCode and choose models from the active model source for your workspace.
- Keep data local: configuration, sessions, app data, wallet data, and browser profiles live on your machine or server.

## Key Features

- **Easy UI setup** — Clone the repo, run `bun install` and `bun run start`, then follow the web setup interface.
- **AI-powered apps** — Install apps for todos, bookmarks, jobs, files, browser actions, journaling, Nostr feeds, translation, memory, peer networking, and more. See the [plugin system](docs/PLUGIN_SYSTEM.md) and [capability services](docs/PLUGIN_CAPABILITY_SERVICES.md).
- **Universal search** — Search participating installed apps from the header, with grouped results and direct resource links. See [universal search](docs/UNIVERSAL_SEARCH.md).
- **In-app notifications** — See app notices in a shared inbox with links to the relevant resource. See [notifications](docs/NOTIFICATIONS.md).
- **Multiple control surfaces** — Use the [web UI](docs/WEB_RENDERER.md), Nostr DMs, terminal chat, or AI-agent tool calls.
- **[Android Companion (Beta)](#android-companion-beta)** — Use your AppWeaver workspace from your phone, especially when your instance runs at home or on a local machine.
- **Responsive workspace UI, push notifications & TTS** — Dock multiple app widgets alongside the chat timeline on desktop, use the compact mobile PWA layout, receive browser push notifications, and listen to assistant cards locally with Piper TTS ([web renderer](docs/WEB_RENDERER.md)).
- **Interactive walkthroughs** — Apps can ship sandboxed guided walkthroughs (`/story`) that run inside AppWeaver or in the static website demo without touching real data ([demo & story system](docs/DEMO_SYSTEM.md)).
- **Flexible Nostr sign-in & onboarding** — Connect with a browser **Extension** (NIP-07), **Google (FROST)** (threshold-sharded Pomegranate keys via ChillDKG for instant onboarding without managing an `nsec`), **Bunker URL** / **Nostr Connect** (NIP-46), **Amber** (Android NIP-55), or encrypted **ncryptsec** (NIP-49).
- **Skills & human-in-the-loop safety** — Manage workspace AI skills (`/skills`), [write or draft custom skills in the timeline](src/commands/skills/FEATURES.md), review AI-proposed mutations before applying them, and approve or reject OpenCode permission requests explicitly in the web UI ([model sources and runtime](docs/MODEL_SOURCES_AND_RUNTIME.md#interactive-permissions)).
- **OpenCode AI runtime** — Configure OpenCode providers locally, queue or pause prompts in web chat ([AI prompt queue](docs/AI_PROMPT_QUEUE.md)), switch between the core model source and installed model-source apps ([model sources and runtime](docs/MODEL_SOURCES_AND_RUNTIME.md)), or expose local HTTP endpoints via the [inference bridge](docs/INFERENCE_BRIDGE.md).
- **Bitcoin-native payments & wallets** — Connect Nostr Wallet Connect (NWC) wallets and keep Cashu eCash locally through the core [wallet, NWC, and payment services](docs/WALLET_NWC_PAYMENTS.md).
- **Local-first data** — AppWeaver stores state in folders you control.

Built with Bun, TypeScript, nostr-tools, OpenCode, Solid, and SQLite.

For contributors, [local documentation](.appweaver/AGENTS.md#local-documentation-and-stable-instructions)
lives beside its owning plugin/module. READMEs and docs evolve with code;
`AGENTS.md` contains stable, explicitly maintained working instructions. Memory
indexes committed source and documentation for discovery.

**Links:** [Nostr](https://nostr.com/) · [NIP-17 encrypted DMs](https://github.com/nostr-protocol/nips/blob/master/17.md) · [OpenCode](https://opencode.ai) · [Cashu](https://cashu.space) · [ngit](https://gitworkshop.dev/ngit)

## Install And Setup

AppWeaver is meant to live inside the project or workspace you want it to operate on. The recommended folder name is `appweaver`.

You can install AppWeaver natively, or use [Docker](DOCKER.md) if you want the runtime dependencies packaged for you.

**macOS / Linux:**

```bash
curl -fsSL https://getappweaver.com/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://getappweaver.com/install.ps1 | iex
```

The installer detects missing dependencies (`bun`, `opencode`, `ngit`, `git`), installs them, clones AppWeaver into `./appweaver`, and automatically starts AppWeaver.

To start AppWeaver again later:

```bash
cd appweaver && bun run start
```

### Manual / Development Clone

If you prefer to clone and set up dependencies manually:

```bash
git clone --depth=1 https://github.com/getappweaver/core.git appweaver
cd appweaver
bun install
bun run start
```

On first start, AppWeaver prints a setup URL in the terminal:

```text
Setup web: http://127.0.0.1:5551/setup?secret=...
```

Ctrl+Click the link if your terminal supports it, or copy and paste it into your browser. The setup page exchanges the boot secret for a temporary browser session and removes the secret from the address bar.

Follow the instructions in the setup interface, then click the restart button when setup says it is ready.

After restart, AppWeaver listens for Nostr DMs, serves the web UI, and accepts local terminal chat from the same terminal process.

The default workspace is **parent**. For example, if AppWeaver is installed at `~/Projects/my-project/appweaver`, the default AI workspace is `~/Projects/my-project`.

Production starts reuse prepared dependencies and the built UI when the recorded
commit matches `HEAD`. `bun run runtime:prepare` forces preparation explicitly.
`/bot update` installs locked dependencies and rebuilds the UI before requesting a
restart. See [runtime preparation and updates](docs/RUNTIME_PREPARATION.md) and the
[prebuilt Alpine image](ALPINE_DOCKER.md).

### Android Companion (Beta)

The **AppWeaver Android Companion** connects your phone to an existing AppWeaver
instance. It’s especially useful for instances running at home or on a local
machine: the phone connects over FIPS without requiring a public AppWeaver URL
or router port forwarding.

1. In your instance’s web UI, open **Account menu → Android App** to find the
   recommended ARM64 APK on [GitHub Releases](https://github.com/getappweaver/core/releases).
2. After installing the APK, select **Generate pairing QR** in the same dialog.
   On your phone, open **FIPS connection → Scan (New)**, scan the code, and
   approve the Android VPN prompt if asked.
3. On later launches, tap **Connect** to use the saved pairing.

See the [Android Companion guide](apps/android/README.md#pair-and-connect-the-companion)
for host FIPS setup and pairing requirements.

## Dependencies

Setup checks the tools AppWeaver expects to find on the server `PATH`.

Required:

| Tool     | Why it matters                                |
| -------- | --------------------------------------------- |
| Bun      | Runtime, scripts, package install, web build  |
| OpenCode | AI runtime and model/provider support         |
| Git      | Core and app updates                          |
| ngit     | Nostr Git remotes, app installs, app updates  |

Optional:

| Tool               | Why it matters                        |
| ------------------ | ------------------------------------- |
| Python (`python3`) | Useful if installing Piper via `pip`  |
| Piper              | Local text-to-speech support          |


Common install links:

- Bun: [https://bun.sh/docs/installation](https://bun.sh/docs/installation)
- Git: [https://git-scm.com/downloads](https://git-scm.com/downloads)
- ngit: [https://gitworkshop.dev/ngit](https://gitworkshop.dev/ngit)
- OpenCode: [https://opencode.ai/](https://opencode.ai/)
- Python: [https://www.python.org/downloads/](https://www.python.org/downloads/)
- Piper: [https://github.com/OHF-Voice/piper1-gpl](https://github.com/OHF-Voice/piper1-gpl)

## Piper TTS

Piper is optional. When configured, AppWeaver can use local speech output without a hosted TTS service.

The setup page can:

- Detect `piper` on your `PATH`.
- Save the detected binary path.
- Download a default voice model to `models/piper/` inside the AppWeaver folder.
- Save the Piper model and library paths into `.env`.

If you install Piper with Python, a common command is:

```bash
pip install piper-tts
```

## Apps

AppWeaver apps add focused tools, commands, data models, widgets, and AI skills.

Install and update apps from the web UI. The app installer shows available apps, compatibility, author metadata, install progress, and restart status.

[Interactive Todo app demo](https://getappweaver.com/apps/todo)

![Todo app screenshot](https://getappweaver.com/screenshots/todo.png)

### Official Apps

| App | Description |
| --- | ----------- |
| **Todo app** | Create, organize, and draft task updates with AI help. |
| **File manager** | Browse workspace trees, inspect files, and manage project content. |
| **Job scheduler** | Schedule one-off and recurring jobs for AppWeaver to run later. |
| **Bookmark manager** | Save, search, categorize, and publish bookmark collections. |
| **Browser actions** | Drive browser sessions for web automation and research tasks. |
| **Captain's Log** | Adds private journaling, searchable notes, drafts, and optional publishing to Nostr. |
| **Nostr Radar** | Intentional Nostr reader that fetches posts from follows, classifies them with AI, and organizes topics/moods. |
| **Second Brain** (`memory`) | Local second brain for searching and querying workspace code and Markdown with citations. |
| **AI translate** | Translate plain text and Markdown using a configurable AppWeaver AI backend and model. |
| **PayPerQ** (`ppq`) | Use PayPerQ chat models through an attested local proxy with balance checks and Lightning top-ups. |
| **Performance monitor** | Collects AppWeaver performance traces and displays recent operation waterfalls. |
| **System One** | Typed decision capability provider and HTTP decision bridge integration. |
| **Relay Manager** | Back up, compare, sync, and migrate Nostr events across relays. |
| **FIPS** | Experimental Nostr-native FIPS peer networking and UDP NAT traversal. |
| **Teams Todo** | Local-first collaborative SQLite boards and semantic event sync over FIPS. |

## AI Models, Wallets, And Inference

OpenCode is the AI runtime. Configure providers in your workspace's managed OpenCode configuration, or install a model-source app to supply its own catalog and runtime configuration ([model sources and runtime](docs/MODEL_SOURCES_AND_RUNTIME.md)). Use `/ai source` to see available sources and `/ai source core` to return to the core OpenCode catalog. For example, the optional PPQ app provides its own model source and funding flow. You can also expose authenticated local HTTP endpoints under `/v1` with `/bot inference-key` ([inference bridge](docs/INFERENCE_BRIDGE.md)).

AppWeaver supports both **Nostr Wallet Connect (NWC)** wallets and a built-in **Cashu** eCash wallet ([wallet, NWC, and payment services](docs/WALLET_NWC_PAYMENTS.md)). The Cashu wallet does not mint via Lightning directly; use an external Cashu wallet such as [cashu.me](https://cashu.me) or Minibits to receive sats, then paste the Cashu token into AppWeaver.

To use the local Cashu wallet:

1. Configure or generate a Cashu wallet in setup.
2. Set a mint with `/cashu mint <mintURL>` if needed.
3. Receive tokens with `/cashu receive <token>`.

To add an NWC wallet, run `/nwc add` to open the authenticated web form (URIs are stored server-side and never returned to the browser).

Useful commands:

| Command                  | Description                        |
| ------------------------ | ---------------------------------- |
| `/nwc list`              | List and manage NWC connections    |
| `/nwc add`               | Add a named NWC connection         |
| `/nwc balance`           | Show an NWC wallet balance         |
| `/cashu mint [url]`      | Show or set your Cashu mint URL    |
| `/cashu balance`         | Show local Cashu wallet balance    |
| `/cashu receive <token>` | Receive a Cashu token              |
| `/cashu history`         | Show recent Cashu spend history    |
| `/wallet list`           | Show the aggregate wallet overview |
| `/ai source`             | List installed model sources       |
| `/ai models`             | List models from the active source |
| `/bot inference-key`     | Generate or rotate HTTP bridge key |


## Docker And Server Setup

Docker is the recommended VPS deployment path. See [DOCKER.md](DOCKER.md) for the full container setup, [ALPINE_DOCKER.md](ALPINE_DOCKER.md) for the reduced SHA-pinned Alpine image, and [docs/ALPINE_SETUP.md](docs/ALPINE_SETUP.md) for native Alpine VPS setup with Caddy.

## Development

Use watch mode while changing AppWeaver itself:

```bash
bun run watch
```

`bun run watch` runs AppWeaver under a small watcher that restarts only when `restart.requested` is created or touched. It does not restart on every save. AppWeaver deletes `restart.requested` on startup.

For contribution hooks:

```bash
bun run contrib:setup
```

When changing AppWeaver core code, run targeted checks where possible or `bun run lint` for broad changes. See [.appweaver/AGENTS.md](.appweaver/AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for contributor and AI-agent workflow details.

If you want AppWeaver to work on its own core code, set the workspace to `appweaver` in setup or the web UI.

For app/plugin development, see [PLUGINS.md](PLUGINS.md).

## Documentation

### Architecture & Plugin Platform

- [Plugin system](docs/PLUGIN_SYSTEM.md) — plugin structure, `BotPlugin` lifecycle, CLI/skill generation, and kind `32107`/`8107` catalog events
- [Plugin capability services](docs/PLUGIN_CAPABILITY_SERVICES.md) — versioned capability contracts, provider registration, and chooser UI
- [Web renderer & UI contracts](docs/WEB_RENDERER.md) — `WebNodeRoot` Shadow DOM rendering, desktop dock, keyed reconciliation, and structured command parsing
- [AI draft sessions](docs/AI_DRAFT_SESSIONS.md) — interactive draft-review loop pattern across plugins
- [Session-linked draft reviews](docs/SESSION_LINKED_DRAFTS.md) — proposed Todo assignments, review checkpoints, and shared inbox ([implementation plan](docs/SESSION_LINKED_DRAFTS_IMPLEMENTATION_PLAN.md))
- [Demo & story system](docs/DEMO_SYSTEM.md) — `/story` walkthrough runtime, sandboxes, and static landing demos
- [Universal search](docs/UNIVERSAL_SEARCH.md) — `search:v1` / `resource-view:v1` contracts and header search dialog
- [Branding & metadata](docs/BRANDING.md) — canonical naming, repository metadata, and product vocabulary

### AI Runtime, Nostr & Wallets

- [Model sources & managed OpenCode runtime](docs/MODEL_SOURCES_AND_RUNTIME.md) — workspace config, concurrent runtimes, interactive permissions, and child watchdogs
- [AI prompt queue & pause](docs/AI_PROMPT_QUEUE.md) — web chat prompt queueing, cooperative pause, and verification status
- [Shared inference bridge](docs/INFERENCE_BRIDGE.md) — authenticated `/v1` HTTP endpoints for LLM chat and System One decisions
- [Nostr event resolution & caching](docs/NOSTR_EVENT_RESOLUTION.md) — bounded `nostr-cache.sqlite`, NIP-65 relay ordering, and graph resolution
- [Event enrichment NIP draft](docs/EVENT_ENRICHMENT_NIP.md) — provisional kind `31562` event enrichment proposal
- [Wallet, NWC & payment services](docs/WALLET_NWC_PAYMENTS.md) — core interactive payment modal, NIP-47 NWC client, and monetary types
- [Roadmap module](docs/ROADMAP_MODULE.md) — Nostr-native public issue tracker and zap-prioritized roadmap

### Deployment, Operations & Active Plans

- [Runtime preparation & updates](docs/RUNTIME_PREPARATION.md) — `.appweaver/prepared-commit` contract, `/bot update`, and Alpine seed checklist
- [Alpine server setup](docs/ALPINE_SETUP.md) — `scripts/alpine-setup.sh`, Caddy TLS backup/restore, SSH forwarding, and tmux
- [FIPS networking & local-first team apps](docs/FUTURE_OF_APPWEAVER.md) — peer networking architecture, soft grants, and SQLite semantic events
- [Android FIPS wrapper implementation plan](apps/android/IMPLEMENTATION_PLAN.md) — monorepo layout, Intel Mac connectivity proof, and QR-linked device authentication
- [Peer capabilities implementation plan](docs/PEER_CAPABILITIES_IMPLEMENTATION_PLAN.md) — core `peer-network:v1` / `peer-channel:v1` contracts and C3 status
- [Teams Todo implementation record](docs/TEAMS_TODO_IMPLEMENTATION_PLAN.md) — status and pointers to owning `plugins/teams-todo` docs
- [Plugin payments plan](docs/PLUGIN_PAYMENTS_PLAN.md) — paid catalog offers, zap receipts, and buyer verification checklist
- [Plugin payments: recovery, recourse & reviews plan](docs/PLUGIN_PAYMENTS_RECOVERY_AND_REVIEWS_PLAN.md) — license export/import, DM recourse, and NIP-22/NIP-32 reviews
- [Wallet & NWC payments implementation plan](docs/WALLET_NWC_PAYMENTS_IMPLEMENTATION_PLAN.md) — remaining Cashu adapter, automation connections, scheduler v3, and NR zap phases

## Troubleshooting

- **A bug only happens with your data**: See [Reproducing data-dependent bugs](CONTRIBUTING.md#reproducing-data-dependent-bugs) for a local replay and bug-reporting workflow.
- **No setup page opens**: Copy the full setup URL from the terminal or Docker logs into your browser. Confirm port `5551` is reachable locally.
- **A dependency is missing**: Install it, restart AppWeaver, then reload setup. Setup checks the server process `PATH`.
- **Nostr DMs do not arrive**: Confirm `BOT_RELAYS` matches the relay URLs your Nostr client uses for encrypted DMs. Some relays require NIP-42 AUTH.
- **No ready DM**: Check relay connectivity and your master pubkey. You can disable ready DMs with `READY_ENABLED=0`.
- **Wallet not available**: Configure a Cashu mnemonic in setup before using wallet commands.
- **More visibility**: Run with `DEBUG=1` to see subscription filters, incoming events, publish targets, and AUTH challenges.
