# Session-linked draft reviews

**Status:** Proposed design for Todo #486, “attach session and agent, switch to that session.” See the [implementation plan](SESSION_LINKED_DRAFTS_IMPLEMENTATION_PLAN.md).

## Goal

Use Todo as a dashboard for work delegated to AppWeaver sessions. The user can open the conversation behind an assignment, see which proposals need review, and decide how much an agent can do independently. Web chat already tracks runs and queues per session, so a review in one session must not stop work in another. Concurrent sessions can still share a checkout; this feature does not isolate file edits.

## Assignment and modes

Todo owns the attachment between one Todo item and one AppWeaver session. A session has at most one attached item, and an attachment reserves the item and its entire subtree. Reject an attachment if the target, any ancestor, or any descendant already has an attachment. Enforce this in Todo, including for tree moves that would introduce overlapping assignments. The user attaches, detaches, and changes the mode. Marking the attached item done detaches its session automatically. Attaching an existing session does not run the agent. Assigning a new session through the web dialog queues its initial prompt only after the attachment is saved, wrapped with the attached Todo's ID, title, and description, the attachment mode rules, and a direction to use the todo skill; the user's prompt follows as the task. The first turn uses the chosen model without changing the active chat or workspace model selection.

| Mode | Behavior |
| --- | --- |
| **Wait for review** | Save the proposal and hold the originating tool result until the user decides. A tool call can propose a related set of changes, such as a subtree. |
| **Keep working** | Apply eligible creates, updates, and deletes directly within the assigned subtree. Other proposals require review. |
| **Allow status updates** | Apply status-only updates directly within the assigned subtree. Other proposals require review. |
| **Review completion and deletion** | Apply creates under the attached root or its descendants, non-completion updates to descendants, and a status-only Pending → In progress transition on the root without a review notification. Other root updates, completion, deletion, and writes outside the branch require a draft. Return the draft reference without waiting. |

The mode belongs to the attachment. **Review completion and deletion** is recommended and preselected in the current, new, and other session forms; an existing attachment starts with its saved mode instead. Each form allows changing the mode before confirmation. Todo enforces direct status permission using the current attachment and verified caller, and only for a status-only operation. Capture the linked item when a proposal is created so reassignment never moves old drafts. Mode changes govern future calls; an existing draft retains the mode under which it was created.

The current Todo tooling resolves the reported `sessionId` from the tool call and applies the subtree rules above. Today, calls that fall back to drafts return the draft reference immediately. The review flow below will make the tool wait when it decides review is required, including for Todo creation with no attachment. Direct writes return normally.

Session-linked mutations use one operation per tool call, such as `set_status`, `rename`, or `create`. Each operation has a strict input schema that rejects fields from other operations. Only `set_status` is eligible for direct application under **Allow status updates**. A single `create` can still include a description and nested subtasks: creating a subtree is one proposal. Changing the status and title of an existing item takes two calls, with separate reviews when required.

## Review decisions

All three decisions finish a waiting call. A replacement draft, if requested, belongs to a new call.

| Decision | Todo effect | Result returned to the originating agent |
| --- | --- | --- |
| **Accept** | Apply the proposal successfully before resolving the review. | `accepted`, with the actual result and any newly created Todo IDs. |
| **Reject** | Close the proposal without applying it. | `rejected`, with the optional user note. |
| **Request revision** | Close the original proposal without applying it. | `revision_requested`, with the original draft reference and the user's correction instructions. The originating agent can submit a new draft linked to the original. |

Closing or deferring the dialog is not a decision. A failed or conflicting application must not return `accepted`. Recheck the targeted fields on approval and show a conflict if approving would overwrite a newer edit. Review decisions and acceptance retries must be idempotent across clients.

This differs from the [existing draft-session pattern](AI_DRAFT_SESSIONS.md). Standalone Todo `revise` currently calls a Todo helper agent and replaces a create draft; interactive `todo ai` revises a create draft in place. Session-linked **Request revision** hands feedback back to the originating agent instead. Keep the legacy flow for standalone drafts. For session-linked drafts, review entry points must share the same decision path so an old command cannot remove a draft while leaving its tool call waiting.

## App and runtime boundaries

- **Todo plugin:** owns assignment rules, proposal payloads, previews, validation, and application. It provides a stable, app-scoped draft reference and the context necessary to identify the linked item.
- **AppWeaver core:** provides the [generic notification inbox](NOTIFICATIONS.md), resource navigation, and read-only session directory. The inbox stores notices, resource addresses, and optional action buttons, not proposal payloads or decisions. The owning app handles authenticated review actions and keeps the result durable.
- **Managed OpenCode:** the first proof uses the ordinary CLI tool call. Consider extending the existing [intervention plugin](../templates/opencode-plugins/appweaver-intervention.ts) only if Bash's timeout is insufficient. Treat caller-supplied session IDs as attribution hints, not proof of runtime identity.

### Live wait

1. The tool persists the draft and publishes a notification with an address pointing to the owning app's draft view. The CLI flushes the inbox invalidation before waiting.
2. The CLI call waits within its shell budget, checking the app's durable outcome without holding a database transaction. Pub-sub can speed up wakeups, but a missed event cannot erase a decision.
3. Once a decision is committed, the tool returns the recorded result to the model. Cancel or timeout leaves the draft reviewable. Recovery uses the existing draft reference rather than repeating the mutation.

### Reinstatement after stopping or restarting

SQLite restores access to the checkpoint, not the old Promise. The [managed OpenCode watchdog](../templates/opencode-plugins/appweaver-parent-watchdog.ts) can terminate OpenCode when the host disappears. The draft remains reviewable and the decision remains available to the original session; reviewing it does not start a run on its own.

For user-initiated recovery, expose a session-scoped lookup and reattach operation. The user can start a fresh turn in the original session with “Continue from draft #123”; an optional **Continue in session** action can supply the same reference. If the draft is pending and its original checkpoint required a wait, bind the new call to that same review without creating a draft or sending another notification. If it is resolved, return the stored result, note, or revision instructions without reapplying anything. Reinstating the exact interrupted turn or resuming automatically is out of scope.

## Review UI and delivery

- **Agent questions:** For a decision or qualitative review needed before continuing, the agent uses its existing question form and waits before taking the dependent action. Core owns the form and its [inbox entry](NOTIFICATIONS.md); Todo surfaces the same entry through the attached item’s bell. Answers do not apply a Todo draft. The initial prompt for new attachments explains both paths.
- **Todo row:** The attachment link stays visible; the bell appears only when an attached session has an open question or the Todo has a pending draft. One entry opens directly; multiple entries open a compact list with a count. Questions are scoped to the attachment's session, while draft notices stay linked to their Todo even after detach. The Todo's own status remains visible.
- **Todo toolbar:** **↓** cycles through the active session's attachments, expanding the path in the current board, scrolling, and highlighting the row. A scope or filter that hides the row produces a hint without changing the view.
- **Top bar:** The generic inbox badge counts open notifications across apps. A Todo review notice names the item, summarizes the proposed change, and offers **Review draft**, **Accept**, and **Reject**. Both decisions reuse the draft view's commands. Opening the inbox or the draft view does not clear the badge; resolving the draft does.
- **Delivery:** Update badges silently across connected clients regardless of their current chat session. Suppress OS push when a client for this user and instance is actively foregrounded; a background socket alone does not count. When nobody is active, target one preferred eligible destination rather than broadcast. Group repeat alerts for the same assignment. Native Android delivery should open the companion directly into the review when tapped, with a safe fallback to the inbox if the draft is already resolved. The in-app inbox remains available regardless of push delivery.

### Live Todo widget subscriptions

1. When the Todo widget opens with items attached to sessions, it subscribes to those assignment scopes over the authenticated AppWeaver WebSocket. Update subscriptions when the widget's scopes change, unsubscribe on close, and remove listeners on disconnect. The host controller keeps the subscriptions in memory. The top-bar inbox can listen independently of the widget.
2. After a Todo tool call commits a change, the tool path publishes a scoped invalidation to the host controller. Host-side review actions publish through the same path. A tool running in a separate process reports the committed change through the authenticated host bridge; a process-local callback there cannot reach the host's listeners. The controller sends a small invalidation to matching subscribers. Use a generic plugin/resource scope and affected resource references, so core does not need to know how Todo trees work.
3. The widget uses the invalidation to refetch only the affected visible [fragments](WEB_RENDERER.md#widget-fragment-transport). Extend fragment slots to reload after their initial load and reconcile the returned nodes by stable keys. Refetch the containing branch when a filter or sort changes which rows belong there. Preserve scroll, expansion, and focus where the affected elements still exist; defer reads for unloaded branches until they open.

Subscriptions and invalidations are ephemeral: no SQLite event table, stored cursor, or replay. Establish the subscription and read the current view on open and reconnect so a missed event does not leave the widget stale. Todo rows, attachments, and review outcomes still use their existing or planned durable storage.

## Decisions left for implementation

- Verify the CLI wait and cancellation behavior in a managed OpenCode run. If the shell budget is too short for a realistic review, evaluate the post-tool hook before making a stronger wait guarantee.
- Choose where provider application receipts live and how core reconciles them safely after a crash. Retain resolved draft references long enough to support revision links and manual recovery.
- Decide how **Keep working** addresses proposed subtasks, and whether review needs a multi-draft batch beyond one structured proposal per call.
- Choose the draft glyph, Android background delivery transport, and presence expiry/fallback rules. The companion's VPN foreground notification is not a draft-push receiver; browser/PWA Web Push is not evidence of native delivery.
