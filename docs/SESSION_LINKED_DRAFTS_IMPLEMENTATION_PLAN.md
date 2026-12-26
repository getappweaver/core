# Session-linked draft reviews: implementation plan

**Tracking:** Todo #486. **Status:** Todo attachments and attachment-scoped status refresh are implemented. Authenticated verification of the narrowed scope and agent review behavior are pending. The [design](SESSION_LINKED_DRAFTS.md) is the behavior contract. Update this checklist as code and verification land.

## 0. Build the generic notifications foundation (#520)

- [x] Persist notifications in the core DB and expose a scoped app publisher. A one-off SQLite check covered resource address round-trip, deduplication, recipient isolation, and publisher invalidation.
- [x] Implement the authenticated in-app inbox and live badge, with a SQLite snapshot on reconnect. Targeted lint and web type checking passed.
- [x] User confirmed the seeded notification inbox example worked in the authenticated UI.
- [ ] Verify live draft delivery, row bell, and clearing after a decision in the authenticated UI.
- [ ] With a pending draft already in the inbox, connect or reconnect a paired Companion and verify that it appears before any new notification arrives.
- [x] Invalidate the parent tree item after structural subtask changes. An in-memory check confirmed that draft approval publishes after commit and the same parent fragment adds and removes its child branch on first-child creation and last-child deletion.
- [ ] Verify the expand toggle appears and disappears without reload in an authenticated widget after accepting first-child and last-child drafts.

## 1. Prove the live review loop (#521, #507)

- [x] Return a short inbox confirmation after publishing a draft notice. Keep the full preview and active-prefix commands as the fallback (#508); an in-memory check covered a custom prefix.

- [ ] Add a Todo-owned durable decision/result keyed by draft ID. Make applying an approved proposal and recording its result atomic; reuse the same decision path from the existing commands and draft resource view.
- [ ] Verify a fresh tool draft after host restart. The notification links to an app-owned `resource-view:v1` draft preview with Accept and Decline. An unattached root proposal has no Todo row yet.
- [ ] Keep the CLI call open with a bounded, cancellable lookup of the Todo result. Check before sleeping and return the existing draft reference on timeout, with instructions not to replay the mutation. Consider a post-tool hook only if the shell budget proves inadequate.
- [ ] Prove end to end: propose a Todo in session A, approve from outside A, and see A receive the applied Todo ID before its next model step. Confirm session B can progress while A waits. Also verify Stop releases the waiter without resolving the draft.

## 2. Wire Todo assignments and review decisions

- [x] Implement Todo-owned attachments and mode selection. An in-memory check verified the rendered dialog schema, mode changes, detach, one-to-one constraints, subtree exclusivity in both attachment orders and on moves, and cleanup when an attached Todo is deleted.
- [ ] Verify the attachment dialog in an authenticated client: attach with the recommended mode, change mode, open the session, and detach.
- [x] #511: Add a web dialog that creates an unselected session, saves the attachment, and queues the initial prompt with per-turn backend, model-source, and model selections. Targeted lint and web type checking passed. An in-memory check validated the dialog, multiline prompt forwarding, attachment-before-start ordering, and overlap rejection.
- [ ] #511: Verify **Assign a new session** in an authenticated client. Create assignments on disjoint branches, verify overlap is rejected, confirm the first prompt uses the selected backend, source, and model, and open each new session from its attachment.
- [ ] Verify the new backend, model-source, and autocomplete model inputs in an authenticated client, including switching sources and retaining entries after a validation error.
- [x] #519: Wrap the new-session initial prompt with attachment instructions (Todo ID/title/description, mode rules, and a direction to use the todo skill) at the **Create and start session** launch. Targeted lint passed.
- [x] Auto-detach a session when its attached Todo is marked done, freeing the session and subtree for reuse. Also remove the unused `cancelled` status (zero rows in the live DB; no UI path set it). Targeted lint passed.
- [x] #554: Add **Review completion and deletion** with review-only root edits, direct subtask work, and non-blocking drafts. An in-memory check verified migration of existing attachments, overlap protection, and direct-versus-draft routing.
- [x] #575: Recommend and preselect **Review completion and deletion** in all session attachment forms, retaining saved modes for existing attachments.
- [x] Verify the new mode in the authenticated dialog and live Todo tools: user selected the mode, subtask #558 was created directly, and requesting Done returned review draft #20. A subsequent list showed #558 as Done.
- [x] #584: Allow a status-only Pending → In progress transition on the attached Todo in **Review completion and deletion**, without an approval draft or inbox notice. Targeted lint passed, and an in-memory check verified direct application with no notice and preserved review for mixed root updates, completion, deletion, and out-of-branch writes.
- [x] #584: After host restart, the live attached session moved Todo #584 from Pending to In progress directly, without a draft or review notice.
- [ ] Record immutable draft origin and linked item, separately from the legacy draft-review grouping ID.
- [ ] Wire **Wait for review**, **Keep working**, and **Allow status updates** across agent mutations. Add a safe representation for references to proposed subtasks. Enforce that direct writes are limited to attributed status-only updates within the approved assignment subtree.
- [ ] Give session-linked mutations strict, operation-specific schemas. Verify a combined rename/status payload is rejected, separate calls follow their own review rules, and a subtree create remains one proposal.
- [ ] Route session-linked Accept, Reject, and Request revision through one authoritative review path. Keep standalone Todo revise semantics. Carry revision feedback to the original agent and preserve the link when it submits a replacement draft.
- [ ] Make acceptance retry-safe, including recovery between applying and recording the outcome; detect stale proposals before writes. Verify two clients cannot apply a draft twice, failed approval does not look accepted, and rejection/revision both finish the original wait without applying it.

## 3. Build the shared inbox and Todo entry point

- [x] Wire new Todo tool drafts to the [cross-app notification inbox](NOTIFICATIONS.md) and render a clickable 🔔 on the affected Todo or proposed subtask's parent. The review view reuses the existing Accept and Decline commands, and resolving the draft closes the notice. Targeted lint and a one-off in-memory notification, draft-view, and decline check passed.
- [x] Show a short, selectable confirmation after approval in the review dialog. A one-off in-memory check validated the web response for an accepted update.
- [x] #581: Show the affected Todo and draft changes in the inbox, with Review draft, Accept, and Reject actions. Targeted lint, core/web type checks, and an in-memory check of summary and action persistence passed.
- [ ] #581: Verify in an authenticated client that reviewing leaves the notice open and both inbox decisions close it across connected clients.
- [x] Render a clickable link icon for directly attached Todos; the indicator can render a count when draft counts are available. Targeted lint passed.
- [ ] Verify the Todo attachment icon in the browser: it appears beside directly attached items, opens the attachment dialog, and disappears on detach.
- [x] #547: Add the Todo-owned card-header shortcut for focusing the active session's attachments regardless of list scope, filters, or collapsed branches. Targeted lint, type checking, and an in-memory check of the toolbar action and focus response passed.
- [x] #547: Change the shortcut to reveal in place and preserve board scope and filters. Targeted lint, core/web type checks, and the Companion UI build passed.
- [x] #547: User confirmed the reveal shortcut works in an authenticated client.
- [ ] #547: Verify reveal with collapsed, paged, filtered and flat views, and multiple attachments.
- [ ] Add the pending-draft count and shared review entry point. Show the session title and **Open session** above draft previews and review controls. Use the shared dialog structure and generic session navigation rather than adding Todo branches to the core renderer.
- [x] Surface live agent questions in the authenticated inbox and on attached Todo rows. Reuse the same form and clear notices when answering, withdrawing, or stopping. Include question-tool guidance in the attachment's initial prompt. Targeted lint and core/web type checks passed; an in-memory check covered opening the resource, owner/session scope, retry after a failed answer, and cleanup.
- [x] User confirmed the question UI check, including cross-session submission from the Android Companion inbox.
- [ ] Verify a simultaneous Todo draft remains actionable when answering a question.
- [x] Route structured answers by question ID and acknowledge submissions separately from the chat run. Show sending, accepted, and inline error states in the form. Targeted lint and core/web type checks passed.
- [ ] Verify authenticated submissions from both the timeline and the notification modal, including inline failure feedback and the confirmation after the backend accepts an answer.
- [x] Add an in-memory host controller for scoped invalidations over the authenticated WebSocket and wire the Todo status-control pilot to host commits. Targeted lint and web type checking passed; an in-memory Todo write published the expected key and the fragment reader returned the new status under the same render key.
- [x] Confirm automatic update in the second tab for the [Todo pilot](../plugins/todo/README.md#live-status-refresh) (user verified).
- [ ] Confirm the exact request count and absence of a whole-list refresh in the two-tab pilot.
- [x] Scope the status pilot's subscriptions and committed status events to attached subtrees. An in-memory check verified events for the attached root and descendant, no event for an unrelated item or after detach, and scope invalidation on a move out of the subtree.
- [ ] Verify the narrowed scope in two authenticated tabs after switching chat sessions. Check an attached item, a descendant, an unrelated item, and detach; verify disconnect/reconnect and deferred attachment-scope refresh after editing or hiding the widget.
- [ ] Extend publication to session-linked Todo tool calls and review actions, including calls executed in another process.
- [x] Implement [generic targeted fragment refresh](WEB_RENDERER.md#targeted-fragment-refresh) with keyed reconciliation, a local action, and a callable client trigger. Targeted lint and web type checking passed.
- [x] Use a client-local fragment refresh after **Done** in Todo views that hide completed items. An in-memory check verified that fresh server filtering removes the completed row from both the list-section and nested-branch fragments and leaves views showing Done on their existing refresh path.
- [ ] Verify the **Done** refresh in an authenticated browser, including scroll position and the empty state after completing the last visible Todo.
- [x] Route ordinary list mutations through local status, branch, or results-section fragments. Static checks passed for the web app; in-memory inspection exercised unattached status, real fragment reads after add, rename, and delete, and move-form refresh targeting.
- [ ] Verify local status, add, rename, delete, and move fragments on attached and unattached Todos, including empty branches, paging and filtered results.
- [x] Add a results-section fallback when a subtask's branch cannot accept the refresh. A one-off dispatch check verified the fallback runs only when the primary branch declines or is absent.
- [ ] Verify in an authenticated browser that the added subtask appears after the results-section fallback.
- [ ] Reproduce #516 with host `DEBUG=1` and browser verbose logging enabled. Filter both logs for `[fragment-update]`; use the refresh key and fragment ID suffix to follow the dispatch, response, and row application. Compare the committed child ID with the decoded and applied row IDs before refreshing the widget. Remove the temporary diagnostics after the fix is verified.
- [ ] Connect Todo fragment keys to live invalidations. Verify an agent status change updates the relevant branch without resetting scroll, expansion, or focus; a filtered-out row is removed; an unloaded branch does not fetch; and reconnect catches up after missed events.
- [ ] Verify with an authenticated client: the bell stays visible across session switches, an attached item without drafts has no number, a single draft shows `1`, opening a modal leaves counts intact, resolving a draft updates every connected UI, and **Open session** does not submit a prompt.

## 4. Reattach after a stopped or interrupted run

- [ ] Expose authorized lookup and reattachment by draft reference from the originating session. A pending checkpoint can acquire a new waiter; a resolved checkpoint returns its stored outcome instead of replaying the write. Preserve audit history after detach or reassignment.
- [ ] Support a user-started fresh turn with the draft reference; consider a **Continue in session** shortcut. Verify pending and resolved recovery after a controlled restart without duplicate drafts, pushes, or writes. Do not make automatic turn recovery a release requirement.

## 5. Add presence-aware native Android delivery

- [ ] Add foreground presence with expiry for browser, PWA, and companion clients. Route interruptive notifications to at most one preferred eligible destination and coalesce repeat draft alerts. Keep badge synchronization independent of push.
- [ ] Choose and implement the Android background delivery mechanism, notification permission/registration, and tap routing into the authenticated companion review view. Use a minimal push payload and load review contents after opening the app.
- [ ] Verify on a paired phone: a foreground desktop or phone UI suppresses OS delivery, a background tab does not, one notification arrives when all clients are inactive, and tapping opens the companion rather than a browser. Check cold start and already-resolved drafts.

## Scope and rollout

Start with the managed OpenCode path and Todo as the first provider. Confirm runtime behavior before expanding the UI and prove in-app review before depending on Android push. Multiple sessions per item, multiple items per session, wholesale migration of existing draft providers, and transparent restoration of interrupted OpenCode turns are not part of this plan. Record actual verification and platform limits before checking off a phase.
