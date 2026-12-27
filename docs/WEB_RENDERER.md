# Web Renderer and Web UI Contracts

AppWeaver renders command results as structured `WebNodeRoot` JSON payloads inside Shadow DOM islands (`web/src/components/WebNodeShadowRoot.tsx`) while keeping text command flows working. Core (`src/web/ui-schema.ts`, `web/`) remains plugin-agnostic; plugins supply renderers (`renderers/web.ts`) that map web UI actions into standard command invocations or generic `WebAction`s.

Toolbar actions can use `locate` to cycle through targets in the current widget. Each target names a rendered `storyTargetId`, ancestor tree item IDs to expand, and the hint to display if the row cannot be shown. The client scrolls and briefly highlights the target in its own Shadow DOM without running a command or clearing the current filter.

## WebNode primitives and form behavior

Reusable local date/time display: `timestamp` elements accept `timestampMs`
(epoch milliseconds) and an optional `label` prefix. The client formats them in
the browser's locale/timezone, including the timezone abbreviation, with an ISO
datetime/tooltip for the exact instant. Standard text size/tone/style props apply.

`textField` supports `inputType: "datetime-local"` for a native date/time picker.
Supply a timezone-qualified ISO datetime in `value` to display that instant in
the browser's timezone. On form submission, nonempty date/time fields are
converted from browser-local time to UTC ISO strings before merging into action
arguments/options. Date-only and time-only fields keep their existing string
semantics. The picker supports second precision.

`select` supports `choiceSource: "nostrAccounts"` with `formFieldName` to submit
a public key from the current browser Nostr account or a named saved bunker
connection. Choices are resolved client-side from the shadow-root account context
and authenticated bunker-connections API, using `data.userPubkey` (not the remote
signer server key). Choices load automatically on mount with loading/error feedback; it does
not invoke signing, switch the authenticated account, or send credentials through
form submission. With no connected account it explains how to connect; plugins
may offer a separate manual `textField` fallback. Static `select` behavior is
unchanged when `choiceSource` is omitted.

Static `select` elements may also supply a command `action` to run immediately on
selection, without a containing form or submit button. `formFieldName` identifies
the selected scalar argument; include that name in `formOptionFieldNames` to put
it in command options instead. The selected value replaces that one action field,
preserving other arguments/options and normal root replacement. Without `action`,
selects retain their ordinary form-input behavior. `ariaLabel` labels the native input.

Generic command forms render boolean options as checkboxes, using their web default
or false. A single named boolean checkbox in a command `form` submits its checked
state as a boolean, including false; repeated-name checkbox groups keep their
value-array behavior.
Optional false flags are omitted from the built-in text invocation bridge.

Persistent command forms keep their field values on submission, including while a
request is pending or fails. Automatic hide/reset is limited to forms with both a
`revealId` and `hiddenUntilRevealed: true` that are currently revealed. Editor Save
actions rely on the returned root to supply saved values or a retained error draft.
Plugins should parse web `PluginInvocationContext.jsonPayload` as structured arguments/
options; the display-oriented CLI bridge does not preserve scalar whitespace boundaries.

Generic `details` and `summary` tags render native HTML disclosures, collapsed
initially. Put a `summary` element first in a `details` element's children,
followed by the expandable content. Native keyboard interaction applies; scoped
stylesheets can style the heading and body without introducing custom actions.

Generic `ruby` and `rt` tags render native HTML5 ruby annotations (`<ruby>` and
`<rt>`) for inline phonetic/reading hints above base text (for example inside
`text`, `summary`, or `box` elements). Nest base text nodes and `rt` child
elements inside `ruby`.

`treeItem.expandOnceKey` requests additive expansion once per item/key within a widget's
saved tree state. Mark ancestors too when a nested item must become visible. Repeated
renders/polls preserve subsequent manual collapses; a new context key expands again.
Unrelated expansion states are preserved, with no focus/scroll or collapse-all behavior.
Lazy branches invoke their existing load action on that first expansion when needed.

### Keyed tree reordering

A `tree` can opt into `props.reorder: { action, field, target }`, where `action` is a
command and `target` is `arguments` or `options`. Only direct `treeItem` children with
a nonempty `props.reorderKey` participate. Unkeyed rows, diagnostics and descendants
remain outside the movable set. Keys must be unique. This is sibling ordering, not
reparenting or cross-tree dragging.

Keyed items render a small pointer-drag handle. The drop marker indicates before/after the target summary. Only a
completed changed move invokes one command, replacing `action[target][field]` with the
full ordered key array and preserving the caller's other arguments/options. No command
runs during pointer movement. Escape, pointer cancellation, window blur, root updates
and unmount cancel the gesture and remove listeners/markers. Reordering is blocked
while busy or filtered; unknown/cross-tree targets are ignored. Ordinary unconfigured
trees retain their existing behavior.

The command owner must validate membership and include/check a revision or snapshot
to reject stale actions; the renderer does not persist order or infer domain policies.
There are no built-in keyboard movement shortcuts.
Descendants and unkeyed rows within an opted-in tree reserve a fixed-width, noninteractive
handle gutter matching the drag handle. This keeps hierarchical indentation visible
when only the root rows are movable. Nested trees establish their own gutter setting.

The generic browser `nostr.signEvent` client action accepts
`signingMode: "immediate"` for current-time signing with an
`onSuccessCommand` handoff. Its default remains `"scheduled"`, preserving the
date/runAt requirements of scheduling flows. Immediate signing forwards the
signed event but does not inject a scheduled `runAt` argument or publish it.
It also accepts optional `allowedPubkeys` to restrict the standard signer picker
to the intended account(s); a returned signature from another author is rejected
before the `onSuccessCommand` handoff. Omit it to keep unrestricted signing.

Backend/web

### Background command outcomes and diagnostics

`WebNodeRoot.meta.outcome` optionally supplies `{ state: "success" | "warning" |
"error", message: string }`. Background actions apply this outcome to their
`clientStatus.statusTargetId`; a normal command completion cannot overwrite an
explicit outcome with the action's default success message. Outcomes remain
request-scoped even when the user switches sessions during a running command.

Handlers can stream transient status via `sendReply(encodeCommandStatus(update))`
using [the shared command status contract](../src/web/command-status.ts). Updates
carry the target `id`, state, message, diagnostic output and nullable progress.
`commandStatus` renders an indeterminate bar for pending work without a numeric
fraction, and an expandable diagnostic history for output. Terminal streamed
statuses are also preserved on command completion. These transport updates are
not persisted as timeline events. Keep credentials and private request content
out of diagnostic messages.

### Bot restart notifications

After `/bot restart` successfully requests a watch restart, the backend broadcasts
`process_restart` to every authenticated, non-demo WebSocket connection. Each
tab/PWA window shows the existing `process-restart` client view in its own active
timeline and immediately treats connection loss as an expected restart. The
initiating window's command result uses the same process instance and request
timestamp, so it replaces the live notice rather than creating a second card.
Timeline catch-up also deduplicates notices against persisted command results.
Observer notices are local UI entries; they do not write restart commands into
other sessions' stored history.

The existing authenticated process-instance handshake changes the cards to
“Restarted” after reconnection to a new bot process. Real connection errors still
appear when no restart is expected or the expected-restart window expires. This
notification covers `/bot restart` from web, DM, and local command transports;
unexpected process exits and externally written restart signals do not announce
a restart through this command notification path.

### Universal search and resource views

The authenticated header search uses the shared
[universal-search contracts and coordinator](UNIVERSAL_SEARCH.md). Each source
returns plain JSON, rendered by core into a `tree` with collapsible source
`treeItem` branches and leaf `treeItem` results. Selecting a result invokes
the addressed `resource-view:v1.open` provider through the existing capability
modal; plugins retain ownership of the resulting `WebNodeRoot`.

`run_capability` accepts `resultFormat: "json"` for generic raw capability output
(`capability_result`), or `"web"` (default) for contract-defined `webResult` rendering.
The original fuzzy-file-search operation retains its raw-result compatibility.
Authenticated core consumers use a reserved `consumerAlias` of `core:<component>`;
other aliases resolve to installed plugins. These identify callers for registry
routing/logging, not a plugin sandbox. Source discovery and search don't record
timeline history. Encoded `#/resource/v1/...` links open after authentication.
Markdown file previews and chat markdown render `[label](url)` and autolinks as
real `<a href>` tags: `http(s)`/`mailto` open in a new tab, workspace-relative
paths, local `file://` links (`file:///` and `file://localhost/`), and
`@folder/file.md` mentions use File `resource-view:v1` hashes (validated against
the active workspace on open), and `#heading` jumps to the matching ATX heading.
The markdown source delimiters are dropped; only the label is shown.

### Structured web command parsing and `--`

Web command dispatch runs through `executeBuiltinCommand` and `executeBuiltinJsonCommand` in `src/web/execute.ts`, passing `jsonPayload` through `routeCommand` into `PluginInvocationContext.jsonPayload`.

- **Structured web parsing**: `parseStructuredInput` (`src/system/parser-cli.ts`) produces a validated `ParsedCliInvocation` directly from `{ subcommand, arguments, options }` without lossy whitespace splitting (for example preserving multiline text or embedded `--flags`). Unknown argument/option keys are rejected, and variadic strings become single-element arrays to match `ParsedCliInvocationSchema`.
- **Text `--` separator**: `parseCliInput` (`src/system/parser-cli.ts`) treats bare `--` as end-of-options so all following tokens are parsed positionally even when starting with `-`.
- **Payload typing boundary**: `PluginInvocationContext.jsonPayload` remains `unknown` because non-form callers (such as `src/commands/skills/handler.ts`) also inspect custom `jsonPayload` shapes.
- **Remaining adapter migration**: Official plugins including `nr`, `systemone`, `relays`, `job`, `browser`, `monitor`, `translate`, `teams-todo`, and `todo` use `parseStructuredInput` for web `jsonPayload` invocations; `file`, `fips`, `memory`, and `scripts/plugin-template/adapter.ts.template` still invoke `parseCliInput` directly and rely on `executeBuiltinCommand`'s fallback invocation string.

### Web shell and mobile header strip

- The Solid + Vite web app lives under `web/` (`web/src/App.tsx`, `web/src/components/`, `web/src/layout/`), backed by `src/web/server.ts`, `src/web/routes.ts`, `src/web/command-catalog.ts`, `src/web/execute.ts`, and `src/web/chat.ts`.
- On viewports narrower than 900px, header app icons occupy a native horizontally scrollable single-row strip. Swipe left/right to reach overflow icons; tapping still opens the app. The logo, layout control, and account menu remain outside the strip. Icon images disable native image dragging, and the strip contains horizontal overscroll while permitting pinch zoom. Desktop header placement is preserved via a `display: contents` wrapper.
- **Account → Support Chat** and `/support chat` open the same in-app widget for the [public support room](../apps/landing/README.md#public-support-chat).

### Workspace dock and layout

Desktop viewports render singleton widgets in a dock (`web/src/layout/SingletonDock.tsx`) beside the main timeline/composer column (`web/src/App.tsx`). Mobile browsers keep the compact header layout. The [Android Companion](../apps/android/README.md#open-widgets-while-chatting) uses the same dock as a slide-over, with its own launcher and swipe dismissal. Hiding the slide-over keeps the dock mounted and does not move widgets back into chat.

- Preferences persist in `localStorage` under `appweaver.desktop-layout` (`web/src/layout/desktopLayoutPrefs.ts`): `dockPosition` (`'left' | 'right' | 'hidden'`, default `'left'`), `dockResizable` (default `true`), `dockWidthPx` (default `480`, clamped `260`–`860`), `dockExpandedLimit` (default `1`, `0` for unlimited), and `composerHeightPx` (`null` or clamped `>= 72`).
- When the dock is visible on desktop, singleton widget buttons move from the topbar into the dock header and preserve `data-story-target="header-widget:<command>:<subcommand>"`; modal widget buttons, account, bot status, and layout controls remain in the main topbar.
- The Companion dock reuses the mobile header's horizontal icon strip. Its close button stays outside the strip, and swipes on the strip scroll the icons instead of dismissing the dock.
- Multiple singleton cards can remain open in the dock. Clicking a closed widget opens it; clicking an open widget focuses/scrolls to it; clicking a collapsed card restores and focuses it; closing removes it explicitly.
- When the dock has no open cards and no installed app widgets in its toolbar, it offers **Essential Apps**. **Todo** and **Files** open their entries in the [plugin installer](../src/commands/plugin-manager/README.md#browse-the-catalog), while **Browse all apps** opens the full catalog.
- Each chat session remembers open widgets, their order and collapsed state, tree branches, and dock scroll position in the current browser. Switching sessions or reloading restores that session's layout. Layouts stay cached in memory for the active tab and evict oldest `localStorage` snapshots when storage quota is tight; empty layouts clear their stored key.
- The desktop-only layout control opens a singleton `layout_settings` timeline card whose changes apply live and persist immediately.

Subcommands that are read-only and non-interactive can declare `webSessionRestore: true` to have their dock views or detail modals reopened against current data (including when a dock widget navigates in place to another `webSessionRestore` subcommand via `root.meta`). A widget can set `sessionRestorePayload` on its `WebNodeRoot` when the resolved location differs from the original invocation. The browser stores those arguments and options instead of the rendered widget (which may contain short-lived fragment IDs). The server checks the opt-in and restores without recording an invocation, starting a session, or opening a prompt. Other dock views retain their existing snapshot behavior; their commands are not replayed.

## Widget-wide tree controls

The card-header **Collapse all** and **Expand all** controls apply to every
`treeItem` in that WebNodeRoot, including independent sibling trees and nested
trees inside layout containers. Each top-level tree registers its toolbar with a
stable component token; removing one registration does not clear the others.
Tree-specific filter/actions remain attached to their registered toolbar.

Bulk controls record expansion state for all supplied item IDs, including
descendants whose components are unmounted under collapsed parents. Existing
item IDs retain their state through root refreshes and within the existing
`stateScopeId` cache. New items use the widget's latest bulk preference while that
widget is mounted. Individual reopening overrides the saved state, so refreshing
does not repeatedly force manually reopened items closed. These controls do not
fetch unloaded lazy branches or change archive selection. Inline tree toolbars
remain tree-local, and text filtering retains its match-reveal behavior.

When a `treeItem` sets `props.focused: true`, its enclosing `tree` collapses all
non-ancestor `treeItem`s, expands the focused `treeItem` and its ancestor branches
(and activates the enclosing `tabPanel` if inside `tabs`), scrolls the item's summary
into view below any sticky timeline card header, and plays the focus flash animation.

## Command-backed downloads and uploads

The generic `web.downloadCommand` client action downloads a file generated or
prepared by any command. Its payload contains `command`, `subcommand`,
`arguments`, and `options`. It runs one authenticated JSON command with timeline
recording disabled, without replacing the current root or opening a modal. The
source widget is busy during generation; failures are shown as system messages
rather than downloaded as files.

The target command may return either:

1. An inline **text-file envelope** matching `WebCommandDownloadSchema` in
   `src/web/ui-schema.ts`:

```json
{"filename":"report.txt","mimeType":"text/plain;charset=utf-8","content":"Report contents\n"}
```

2. An opaque **binary transfer handle** matching
   `WebTransferDownloadHandleSchema` in `src/web/transfer-protocol.ts`, minted
   with `registerWebDownload(read)` (`src/web/transfers.ts`):

```json
{"transferId":"<32-hex>","filename":"archive.zip","mimeType":"application/zip","byteLength":4096}
```

For inline text envelopes, the browser creates a UTF-8 Blob and triggers a
temporary download anchor. For transfer handles, the browser fetches
`GET /api/web-transfers/v1/download/<id>` with owner NIP-98 authentication,
reads the binary `Blob`, and triggers the same download anchor.

The generic `web.uploadCommand` client action opens the browser file picker
synchronously inside the click gesture (preserving Safari/mobile user
activation), runs a JSON command to mint a one-shot upload handle via
`registerWebUpload(handler)` (`src/web/transfers.ts`), POSTs the selected files
as `multipart/form-data` to `POST /api/web-transfers/v1/upload/<id>` with owner
NIP-98 authentication, and optionally runs a `refresh` command (populating
`revealPathOption` from the server response's `revealPath`). Upload handlers
capture their authorized destination scope on the host; `src/` and `web/` stay
plugin-agnostic. On Android Companion, both actions use the native
`transfer_bridge` over the paired HTTPS listener (prompting for a destination
with `ACTION_CREATE_DOCUMENT` to stream downloads and streaming
`ACTION_OPEN_DOCUMENT` picks as multipart uploads without passing file bytes
through the WebView). Implementations live in
`src/web/transfer-protocol.ts`, `src/web/transfers.ts`, `src/web/companion.ts`,
`web/src/utils/download.ts`, `web/src/utils/transfer.ts`,
`web/src/socket/companion.ts`, and the generic client-action dispatcher.

Generic `audio` and `video` elements accept a direct `src` or a download
transfer target created with `webDownloadTransferTarget(transferId)`.
Transfer-backed media buffers locally before playback: browsers use origin
private storage with a Blob fallback, and Android Companion uses its native
transfer bridge and serves the buffered file with byte-range support.
`mediaCacheKey`, `mediaByteLength`, and `mediaMimeType` describe the buffered
file; use a cache key that changes with the content. Videos also accept a
`poster` URL.

When an installed app provides `workspace-file-upload:v1`
(`src/capabilities/workspace-file-upload.v1.ts`), the chat composer displays a
compact attach button alongside the always-visible send button and accepts file
paste (`onPaste`) and drag-and-drop (`onDrop`). Uploaded files return
workspace-relative paths that are inserted directly as `@<relativePath>`
mentions in the composer (`web/src/composer/useComposerUpload.ts`).

## Parameterized reveal forms

A widget can render one hidden command `form` per operation. Give each form a
`revealId`, `hiddenUntilRevealed: true`, and `requiresRevealFormInput: true`.
Rows target that ID with a `reveal` action whose `form` payload carries a label,
command arguments/options, and initial `values` keyed by the names of direct
text fields. The renderer merges the arguments/options into the form's command
and mounts a fresh form for the selected target. Only submission runs the
command; selecting a different row or replacing the widget discards the active
form. This works for actions in loaded fragments as well as initial rows.

## Widget fragment transport

Widget fragments are read-only pages of `WebNode` children, sent as
`{ nodes: [...] }` over a separate authenticated HTTP request. The WebSocket can
carry a fragment ID without carrying the page itself. Each response has a
256 KiB UTF-8 limit. Page the source data before rendering to stay under the
limit; there is no byte-level reassembly.

The host's `registerWebFragment(read)` (`src/web/fragments.ts`) returns an opaque
ID for a lazy reader. Capture the authorized workspace scope, filter, and page
cursor in that reader; there is no client-supplied command or path to dispatch.
Readers receive an abort signal and should stop promptly when it fires. Store
only the context needed for the read. IDs are in-memory, bounded by a
least-recently-used cache, and can be used again for explicit retries. If an ID
is evicted or the host restarts, refresh the widget to obtain a new one.

`readWebFragment(id, signal)` in `web/src/utils.ts` validates the page before
returning it. Browser requests use owner NIP-98 authentication; Android uses
the paired device proof on the existing Companion HTTPS listener. See the
[Android development guide](../apps/android/DEVELOPMENT.md) for bridge limits
and rollout.

Render a `fragment` node with `props.fragmentId` to put a load button in a
specific location. Its response replaces only that slot with the returned
children. `props.label` and `props.lazyLoadingLabel` customize the button and
status text. Set `fragmentAutoLoad: true` to load on mount; inside a tree item,
that means individual expansion (or an initially open branch), rather than a
bulk expand. The renderer offers a local retry, aborts on unmount, and keeps
successfully loaded tree pages until the widget is refreshed. Tree filters
include loaded pages without fetching unloaded ones.

Set `fragmentAutoLoadOnly: true` on an automatic fragment to hide the manual
load button and offer **Retry** on failure. A tree item with
`autoLoadExpandedFragments: true` also permits automatic loads on bulk and
restored expansion.

### Targeted fragment refresh

Set `props.fragmentRefreshKey` on a fragment to opt in to targeted refresh. Use
a stable app-namespaced key such as `example:items:active`; the key identifies
what to refresh, while `fragmentId` remains the opaque handle for the read. To
trigger a refresh from a widget action, use:

```json
{"type":"clientAction","action":"web.refreshFragment","payload":{"key":"example:items:active"}}
```

This local action reloads matching mounted pages that have loaded or are
already loading. Existing content remains visible while fetching. The renderer
reconciles the returned children by stable `renderKey` and keeps the previous
page on failure, with a local retry. Repeated invalidations during a fetch
coalesce into a follow-up read. Opted-in tree pages reused from cache revalidate
on remount because they may have missed a refresh while collapsed. If the
fragment handle has expired, use the widget's normal refresh to get a new one.

Give a fragment a stable `renderKey` to keep its mounted rows when its reader
handle changes in a containing refresh. The handle identifies what to fetch,
while the render key identifies the slot to reconcile. A newly seeded slot
reconciles its supplied children immediately; a loaded lazy slot keeps its rows
visible until the new response arrives.

For an inline initial render without an extra fetch, put the initial nodes in
the fragment's `children`. Later reads use the same slot and reconcile against
those nodes. Register a reader that reads current data rather than recapturing
the initial nodes.

Mounted refresh keys subscribe over the authenticated AppWeaver WebSocket.
Call `publishFragmentInvalidation(key)` from a host-side writer after it commits
to trigger matching fragments in all subscribed clients. The socket only sends
the key; each client reads its own fragment. The subscriptions are in memory,
and reconnecting clients resubscribe and refresh their mounted pages using
their existing handles. A host restart invalidates those handles. Writers in
separate processes need a bridge to the host to publish.

Set `props.fragmentRefreshLocal: true` to keep a fragment key out of WebSocket
subscriptions. A command action can set `refreshFragmentKey` to refetch that
mounted fragment in the current client on command completion. Use a key unique
to the rendered view when the fragment depends on that view's filters.

Set `fallbackRefreshFragmentKey` on a command when its primary fragment may
be unmounted or unable to load. The client refreshes the fallback slot only
if the primary slot did not accept the request.

A command with `refreshFragmentKey` can also specify
`revealAfterFragmentRefresh: { targetId, outputPattern }`. If command text
matches the pattern, the widget reveals the target after applying the fragment
response. Use it when a successful change creates or updates the reveal target.
Set `loadVariantDirectly: true` on that hint to read the selected variant on
the refresh itself when the target is mounted. When refreshing a containing
slot instead, the client selects the variant in the same batch that applies
the containing response.

Set `hideRevealOnFragmentApply` to a reveal target ID to close a variant when
the refreshed fragment is applied. This also works when the refresh targets
the containing slot rather than the variant itself.

An automatic fragment can declare `fragmentVariant: { revealId, fragmentId }`.
A `reveal` action selects the alternate reader, and `hideReveal` or a refresh
of the slot restores the default reader. Both responses reconcile into the same
slot. To update a wide section in one pass, mark the final fragment node on
each nonfinal page with `fragmentContinuation: true`. A variant slot follows
those handles in order before replacing its displayed rows. Register read-only
readers and run any writes through command actions.

A `WebNodeRoot` can also declare `refreshOnKey` to rerun its read-only `meta`
command on an invalidation. Use that for changes to the view's structure or
subscription membership. It reconciles the widget in place and defers while
the widget is hidden, busy, or being edited. A deferred invalidation is retried
on visibility, focus, or command state changes, without a retry timer. Keep
ordinary row updates on fragment keys to avoid fetching the full widget.

Publishers call `publishFragmentInvalidation(key)` (`src/web/fragment-invalidations.ts`).
In the bot process this dispatches in-memory only. In other local processes
(e.g. the agent CLI, which runs plugin tool calls in a subprocess), keys are
queued and forwarded best-effort to the loopback internal pubsub endpoint
(`/internal/pubsub` on the web server): the server checks the socket peer is
loopback before upgrading, and the CLI authenticates with a bot-key
NIP-98 token scoped to that path only (the bot pubkey is accepted nowhere
else; browser/`/api/*` endpoints remain master-only), and the server feeds
the keys into the same hub. When the bot is unreachable the publish is
dropped silently — invalidation is a UI refresh hint and must never fail or
stall the underlying mutation. The CLI flushes once after each tool call
(`flushPendingFragmentInvalidations` in `src/web/internal-pubsub-client.ts`).

## Scoped styles (Shadow DOM)

Command web UIs (`WebNodeRoot`, `kind: 'ui'`) render inside a **Shadow DOM** island on the web client. Shared primitives (`.web-node`, `.web-button`, tree, overflow menu, tone utilities, etc.) come from a **base stylesheet** injected automatically; optional **`stylesheets`** on the root payload add presentation-only CSS scoped to that render.

Plugin / handler guardrails:

- `stylesheets` are **presentation-only**. Do not rely on global app classes from `web/src/styles.css`; only `:root` theme variables (for example `var(--color-accent)`) are guaranteed to inherit into the shadow tree.
- Prefer stable string **`id`** values per logical sheet (for example `file-plugin-tree`); the client dedupes by `id` and replaces `cssText` when the same `id` appears again on an updated root.
- Avoid `@import` and remote fonts in v1 payloads; keep CSS self-contained and small.

Schema: `WebStyleSheet` in `src/web/ui-schema.ts` (`{ id, cssText }`); optional `stylesheets` array on `WebRenderResultSchema` / `WebNodeRoot`.

### Opt-in live refresh

`WebNodeRoot.autoRefreshMs` (2,000–60,000 ms) opts a render into polling its own `meta` command. Use it only on read-only view commands, never a command that starts execution. The Shadow DOM host skips polling while hidden/unmounted, busy, or while an input/textarea/select/contenteditable is focused. Requests do not overlap, create timeline entries, or show a pending overlay. Responses use normal root reconciliation and stale-response handling; polling is disposed when the render changes or unmounts. Include a manual Refresh action for recovery after connection errors.

**Shadow mount overflow:** optional `shadowMountOverflow` on `WebNodeRoot` (`'hidden' | 'scroll-y'`). Omitted or `'scroll-y'` lets the inner Solid mount scroll when content is taller than the host (typical timeline cards). Use `'hidden'` when your tree defines its own scroll regions (for example a fixed chrome row plus an `overflow: auto` panel inside `stylesheets`). The file `tree` web renderer sets `'hidden'` so only `.web-file-tree-block` scrolls in the modal.

## Stable identity and pending UI

Refreshed `WebNodeRoot` payloads are authoritative complete trees. The client reconciles compatible element nodes so stateful components can keep local UI state while server-rendered props, children, metadata, and stylesheets update.

- Put `renderKey` on repeated or stateful element nodes. It must be stable across equivalent refreshes, unique among siblings, independent of sorting/counts, and never reused for another element tag.
- Include branch context when one entity appears in several places, for example `topic:nostr:event:<id>` and `mood:focused:event:<id>`. `renderKey` identifies one rendered instance.
- Put `entityKey` in element props when several render instances represent one logical entity, for example `nostr-event:<id>`. Duplicate entity keys are intentional and are not reconciliation keys.
- Unkeyed legacy nodes continue to reconcile positionally. Reordered stateful collections should always provide keys.
- The client uses a focused recursive WebNode reconciler (`web/src/components/web-node/reconcile.ts`) rather than Solid's stock keyed array reconciler because WebNode arrays may mix keyed elements, unkeyed elements, and text nodes. In development mode, `reconcile.ts` logs console warnings for duplicate sibling `renderKey` values and for tag changes under the same `renderKey`.

Command actions may choose pending presentation:

An explicit `surface: 'timeline'` action renders its result in the main timeline, even when the target command has widget/dock metadata. It does not replace the origin widget or modal root. Actions without a surface can update their origin in place via `onReplaceRoot`.

```ts
pendingUi: {
  presentation: 'entity',
  label: 'Updating...',
}
```

- Omitted or `widget` keeps the widget-wide Working overlay.
- `entity` uses the nearest ancestor `entityKey` (`WebEntityKeyContext`), marks every mounted copy in the same widget source pending using reference-counted `(sourceId, entityKey)` state (`beginWebEntityPending`), and falls back to widget pending when no entity is available.
- On `nostrPost` elements (`web/src/components/web-node/nostr-post/WebNostrPostElement.tsx`), entity-pending state sets `aria-busy="true"` on the article and renders a compact `Updating...` overlay while preventing duplicate actions.
- `none` runs without a pending overlay.
- Keep the action's refresh command server-authoritative. Entity pending remains active through refresh settlement, and per-source refresh generation tracking (`refreshGenerationBySource` in `web/src/commands/useCommands.ts`) ignores late results from older overlapping refreshes.
