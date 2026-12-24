# ACP backend and Antigravity profile

**Tracking:** Todo #540. The profile capability, built-in core ACP profiles
(`acp_profiles` SQLite table + `/bot acp` UI), core stdio backend, `/bot status`
picker, and interactive permissions/elicitation UI are implemented. Authenticated
web chat supports selection through `/bot backend` and `/bot status`.

## Core ACP profiles and `/bot acp`

Core ships built-in ACP profile management backed by the `acp_profiles` table in
`dm-bot.sqlite` ([`src/db/acp-profiles.ts`](../src/db/acp-profiles.ts) and
[`src/backends/acp-profiles.ts`](../src/backends/acp-profiles.ts)):

- **Startup discovery:** On boot (and via `/bot acp scan`), core probes known
  ACP presets (`agy`, `claude`, `codex`, `gemini`, `goose`, `kiro`) on `PATH`
  and standard host locations (plus `APPWEAVER_AGY_EXECUTABLE` for `agy`). Newly
  found presets are enabled automatically; uninstalled presets remain visible in
  `/bot acp` as `not found` so the host owner can point them at a custom path.
  User-edited rows (`user_modified = 1`) are never overwritten by startup scans.
- **Custom profiles & UI:** `/bot acp` (and **Manage ACP profiles…** inside
  `/bot status`) lets the authenticated owner toggle profiles, edit paths/args,
  reset built-in presets, or add/remove custom ACP CLIs. Mutations are never
  exposed as AI CLI tools, executables are validated as regular executable files
  on the host, and arguments are spawned directly without a shell.
- **Concurrent agents:** Multiple ACP profiles can be enabled at once alongside
  OpenCode. Each chat session binds to its own `providerId` (`core:acp:<alias>`
  or a plugin `acp-profile:v1` provider) and runs its own subprocess (up to 16
  retained ACP sessions). Legacy `appweaver-agy-plugin/acp-profile/v1` bindings
  are migrated automatically to `core:acp:agy`.

## Claude Code and Codex on Windows

The [Windows installer](../apps/landing/README.md#local-build) optionally installs
each standalone CLI and its ACP adapter. If AppWeaver is already installed, you
can install the missing packages manually with Node.js LTS:

```powershell
npm.cmd install -g @openai/codex @agentclientprotocol/codex-acp
npm.cmd install -g @anthropic-ai/claude-code @agentclientprotocol/claude-agent-acp
```

1. If needed, sign in on the Windows account that runs AppWeaver. For npm
   installs in PowerShell, use `codex.cmd login` or start `claude.cmd` and follow
   the sign-in prompts. For native installs, use `codex login` or `claude`.
2. Start or restart AppWeaver from a fresh terminal. If the profile doesn't
   appear, use `/bot acp scan`. If you previously disabled it, use
   `/bot acp enable codex` or `/bot acp enable claude`.
3. Run `/bot backend acp codex` or `/bot backend acp claude`, then use the chat
   composer's model picker to choose from the models the adapter advertises.

Core discovers npm shims in `%APPDATA%\npm` even if the host's PATH is stale.
If you configure a custom npm prefix, make sure it is on the host's PATH for
future launches. For known npm adapters, AppWeaver launches the package entry
point with `node.exe` directly, including for existing Zed Codex installations.

## Profile capability

[`acp-profile:v1`](../src/capabilities/acp-profile.v1.ts) uses the existing
[capability registry](PLUGIN_CAPABILITY_SERVICES.md). Each plugin that provides
this capability represents one ACP profile. Declare `acp-profile:v1` in the
plugin manifest's `appweaver.capabilities.provides` and register a provider using
the shared `AcpProfileV1` contract and `defineCapabilityProvider`. Runtime
registration, not the catalog, determines what core can select.

Use the registry's provider ID as the stable session binding and its installed
alias and title for selection and display. The required `resolve-launch`
operation takes `{ workspaceTarget }`. It returns one of:

- `{ status: 'ready', launch: { transport: 'stdio', executable, args } }`, where
  `executable` is an absolute path on the host and `args` is an argument array.
- `{ status: 'unavailable', reason }`, with a safe-to-display setup message.

Resolving a launch descriptor does not start or sign in to the agent. `ready`
means the plugin resolved the launch configuration; the runtime still has to
initialize ACP and create the session. Descriptors and error messages must not
contain credentials. The command comes from the installed provider's settings,
not from chat input. Core owns the child environment and workspace directory and
will launch the executable directly without a shell. V1 supports local stdio.

## Core backend

[`acp.ts`](../src/backends/acp.ts) negotiates ACP v1, opens a session, and maps
text, reasoning, tool updates, file diffs (`acp-diff.ts`), and `usage_update`
context occupancy into the shared agent stream and session state. Interactive
`session/request_permission` and `elicitation/create` form requests are bridged
via [`acp-permissions.ts`](../src/backends/acp-permissions.ts) into the shared
web chat prompt UI (cancelling or declining when no interactive client is
attached). Each session has its own subprocess and one active turn. Stop sends
`session/cancel`; if the agent does not finish within three seconds, core
closes the connection. Host shutdown closes retained ACP processes. The backend
bounds the number of retained processes and evicts an idle connection when full.

[`acp-sessions.ts`](../src/backends/acp-sessions.ts) persists the provider ID,
the agent's native session ID (only after startup succeeds), and the latest
reported context token usage (`acp_context_tokens_used` and
`acp_context_tokens_limit`) on the core `sessions` row. The selected model,
thought level, and mode are saved there too (`acp_model_id`,
`acp_thought_level`, `acp_mode`, see
[`acp-session-config.ts`](../src/backends/acp-session-config.ts)) because agents
may report their defaults after `session/load`; core re-applies the saved
choices after reopening, skipping any the agent no longer offers. Config
changes are also published through
[`acp-config-events.ts`](../src/backends/acp-config-events.ts) and pushed to all
connected web clients as `composer_ai_state_updated`, so the desktop and the
Companion stay in sync. When the process is
gone, core uses `session/load` if the agent supports it. If the profile or
session is unavailable, core reports the failure instead of opening a new
conversation behind the same AppWeaver ID. ACP turns routed through the web chat
backend skip OpenCode's model preparation. The client advertises form
elicitation (`elicitation.form`) and does not advertise filesystem or terminal
services.

## Planned runtime and UI

- **Core** owns the generic ACP client, child lifecycle, and session routing.
  Split interactive agent sessions from raw completion support. ACP is not a
  model source for OpenCode and is not exposed by the HTTP inference bridge.
- **Core ACP profiles (`/bot acp`)** auto-detect built-in presets (including
  Antigravity `agy acp`) and store user overrides/custom ACP CLIs in
  `acp_profiles`. Optional `acp-profile:v1` plugins still plug in alongside core
  profiles when an agent needs custom UI or auth helpers.
- **`/bot backend`** lists choices. `/bot backend acp` selects the sole enabled
  profile or asks the user to choose; `/bot backend acp <alias>` selects a
  profile explicitly. `/bot backend opencode` selects OpenCode. OpenCode stays
  the default. `/bot status` exposes a matching picker plus **Manage ACP
  profiles…**.
- **Sessions** record their backend and, for ACP, the stable provider ID. A
  backend or profile change opens a fresh session and makes it active only after
  successful startup. Selecting the current backend and profile is a no-op.
  Existing sessions keep their routing; if their profile goes away, keep the
  transcript readable and report the profile unavailable when sending a turn.
- **Usage:** `/ai usages` in an `agy` ACP session runs `agy usage --json`
  (see [`agy-usage.ts`](../src/commands/ai/usages/agy-usage.ts)) and shows each
  model group's 5-hour and weekly limits, with the active model's group first.
  Other ACP profiles report that usage lookup is unavailable.
- **Model picker:** The existing composer chip lists the active ACP session's
  advertised choices and shows its selected model. Selections use
  `session/set_config_option` and apply only to that session. The source label
  is the session's profile. Favorites and recent-model tracking are OpenCode
  model-source features and are not shown for ACP.
- **Web chat** reuses the composer, timeline, tool and diff cards, and Stop
  button. Translate ACP notifications into the shared agent stream format and
  send permission responses and cancellation to the originating ACP session.
  Show agent-advertised model and effort options; do not auto-approve permission
  requests. Start with supervised, authenticated web chat.
- **Recents and run feedback:** ACP sessions can be removed from Recents without
  deleting their transcripts. A turn starts the shared working indicator even
  if the agent sends no updates, and clears it when the turn settles. Tool cards
  display bounded text from ACP content blocks or raw output, including JSON.
  Completed tool calls with ACP file diffs render inline patch previews scoped
  to that tool call. The session changes chip still shows the session-level
  file list. Empty raw output objects do not replace meaningful tool output.
  `update_steps` calls render their reported checklist in the shared timeline
  card, and `manage_task` list calls are labeled **List agent tasks**. The trace
  for #559 contained checklist inputs but no ACP `plan` events or task-list output.
  See [prompt queue behavior](AI_PROMPT_QUEUE.md#behavior) for ACP FIFO,
  Send now, and cancellation semantics.

Google documents [third-party ACP use](https://antigravity.google/docs/cli/acp/).
Its [Antigravity terms, §6](https://antigravity.google/terms/) distinguish a client
for the unmodified agent from repurposing the harness as a raw model proxy.

## Implementation checklist

- [x] Define and locally check the shared ACP profile capability.
- [x] Implement and locally verify the generic ACP backend and persistent
  session bindings: handshake, streamed text, shutdown, and session reload.
- [ ] Verify cancellation and permission denial against a local fake agent.
- [ ] Verify `/bot backend` and the shared chat timeline in an authenticated browser.
- [x] Wire ACP model selection into the shared composer chip and verify grouped
  model discovery, selection, and session isolation with a local fake agent.
- [ ] Verify the composer picker against Antigravity in authenticated web chat.
- [x] Verify quiet-turn start and completion, text and JSON tool output, and
  preservation of output across partial updates with a local fake agent.
- [ ] Verify Recents removal and the working indicator in authenticated web chat,
  and check expandable output on a new Antigravity command tool call.
- [x] Verify #552 tool-call isolation, partial updates, and empty raw output
  handling with a local fake ACP agent.
- [ ] Verify #552 with a fresh Antigravity edit: expand the inline diff card,
  reload the chat, and confirm the session changes chip still shows the files.
- [x] Add the backend picker to `/bot status`, interactive permission decisions,
  ACP effort/mode selection (`/ai option` + composer popover), ACP file diffs,
  and form elicitation prompts.
- [x] Implement core ACP profiles (`acp_profiles` SQLite table, startup preset
  scan, `/bot acp` UI, custom entries, and `appweaver-agy-plugin` session
  migration) and remove the standalone `plugins/agy` plugin.
- [ ] Verify #559 checklist and task-list labeling in authenticated web chat.
- [ ] Verify backend selection, interactive permissions, and transcript
  rendering. Verify OpenCode and PPQ flows still work and the inference bridge
  cannot route to ACP.
- [ ] With approval, verify the Antigravity flow in a disposable workspace.
- [x] Add opt-in Windows installation of the Codex and Claude Code CLIs and ACP
  adapters, and direct Node.js launch for the supported npm shims.
- [ ] On Windows, verify a fresh install under restricted PowerShell, rerun
  without reinstalling, and confirm signed-in ACP chats and model selection.
