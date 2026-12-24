# Model sources and managed OpenCode runtime

## Ownership

Core owns model-source selection, capability validation, managed OpenCode
configuration, runtime admission, and process lifecycle. Installed apps own their
catalogs, upstream credentials, account state, and source-specific runtime
contributions. The reusable contract is defined in
`src/capabilities/ai-model-source.v1.ts`; host orchestration lives under
`src/core/model-source/` and `src/backends/`.

See [Capability services](./PLUGIN_CAPABILITY_SERVICES.md) for registration and
validation and [Inference bridge](./INFERENCE_BRIDGE.md) for HTTP consumers.
Web chat pause/queue behavior is documented in [AI prompt queue](AI_PROMPT_QUEUE.md).
PPQ-specific accounts, proxy behavior, and funding are documented in the
[PPQ implementation plan](../plugins/ppq/docs/PPQ_PLUGIN_DESIGN_AND_IMPLEMENTATION_PLAN.md).

## Workspace-local configuration

Each workspace has its own canonical normal configuration:

```text
<workspace>/.appweaver/opencode.json   canonical shared base
<workspace>/opencode.json             managed runtime configuration
templates/opencode/opencode.json      tracked bootstrap template
```

Configuration writers update the canonical base rather than treating generated
runtime output as the source of truth. Existing effective configuration is
imported before migration; an existing canonical file is preserved. Malformed
configuration is a blocking error rather than an invitation to replace it with
an empty object. Parent and AppWeaver workspaces have independent managed files.

## Concurrent source runtimes

The workspace's selected source and model are defaults for the main prompt.
Other callers can select a different source and model for their own run.
Managed OpenCode servers are reused per workspace/source/configuration. Different
models within one source use separate sessions and per-prompt model overrides.
Switching the main default does not drain or restart unrelated source servers.

A web session can also pin its own model source and model (a *sticky* session
selection, stored host-side per session). The composer model dropdown and web
chat runs for that session use the pinned source/model; switching the model or
source in the composer picker, or choosing a model when a new session is
created from a Todo assignment, writes only that session's sticky selection.
Sessions without a sticky selection inherit the workspace defaults above, and
commands without a session context (for example DM `ai model`/`ai source`)
keep changing the workspace defaults. Clearing the model selection in a
session removes its sticky selection and returns it to the workspace defaults.

Source-specific configuration is supplied through `OPENCODE_CONFIG_CONTENT`.
OpenCode merges inline configuration with project/global configuration; provider
isolation must be considered for each source instance. Canonical permissions,
tools, agents, MCP servers, instructions, and compaction remain shared base
configuration. Runtime credentials belong to trusted process management and
must not be returned as public capability data or persisted in generated JSON.

## Lifecycle and structural changes

### Interactive permissions

OpenCode `permission.asked` requests are shown in authenticated Web UI timelines
with only deduplicated requested/remembered paths or patterns and **Allow once**,
**Always allow**, and **Reject** actions (the permission name is a fallback when
there are no patterns). Decisions go to the originating SDK server and
workspace; AppWeaver does not automatically approve requests or change permission
configuration. **Always allow** uses OpenCode's session-scoped remembered rules
rather than granting blanket filesystem access.

`src/backends/opencode-permissions.ts` tracks requests for active streaming and
non-streaming runs. It processes permission events and reconciles the pending SDK
list every second to recover missed events and externally resolved requests.
Authenticated browser timeline loads replay the current snapshot, including after
reconnection. Resolved/cancelled requests and completed/aborted runs remove their
prompts; stale or duplicate decisions are rejected. Requests remain scoped to their
session, and demo connections cannot receive or answer them. Non-web callers can
use the authenticated Web UI to answer a pending request; DM approval commands are
not provided.

Manual verification requires an authenticated browser: trigger an external-directory
read, try each decision on separate requests, reconnect/switch timelines while a
request is pending, and cancel a waiting run. Confirm resolved prompts disappear
in other tabs and that source-specific model runtimes receive their own replies.

### Managed processes

The shared OpenCode server checks local ports by trying to bind to `127.0.0.1`
(ports `4099`–`4110` by default). It skips unavailable ports and tries the next
candidate. Listener details from `lsof` are optional; Windows and hosts without
`lsof` can use the same fallback. Set `OPENCODE_SDK_PORT` to prefer another port
and `OPENCODE_SDK_STRICT_PORT=1` to use only that configured port.

The managed runtime controller tracks active runs for each source instance.
Credential rotation and structural configuration updates coordinate affected
in-flight requests. The host bot is distinct from managed `opencode serve`
processes; configuration transitions must not depend on restarting the whole bot.
Source instances stay open until AppWeaver exits; an active count of zero alone
does not trigger retirement.

On Windows, normal shutdown and timeout cleanup use `taskkill.exe /T /F`
scoped to the managed OpenCode server's PID. On Unix, `pkill -P` targets the
server's direct children. If the cleanup utility is missing or fails,
AppWeaver still tries to stop the managed server directly.

`opencode-sdk.ts` passes `APPWEAVER_PARENT_PID` and installs the standalone
`appweaver-parent-watchdog.ts` plugin in every managed server, independently of
intervention hooks and optional system logging. The child checks parent existence
every two seconds and exits if the parent disappears; a permission error does not
count as proof of disappearance. Its timer is unreferenced so it cannot itself keep
the child alive. Normal shutdown still uses `disposeAllOpencodeSdks()`; this is a
fallback for abrupt parent death, not replacement cleanup or a retroactive orphan
sweep. Restart existing managed OpenCode servers to load updated plugin templates.

Job scheduling may pin workspace/source/model options. Sticky sessions are
opt-in and resume only while saved workspace and source bindings remain valid.
Scheduler contracts remain versioned; older consumers retain their existing
task shapes.
