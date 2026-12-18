# Session commands

`/session list` lists sessions for the active workspace. In browser tabs and PWA
windows, `(current)` identifies the session of the window issuing the command.
Both WebSocket command paths forward the request's timeline/session ID through
the [command dispatcher](../dispatch.ts) to the list handler.

Commands without a browser session context (including HTTP command requests)
fall back to the persisted selection for their transport: the workspace web
selection for web requests, or the current DM session for DM/local requests.
Listing sessions does not change any selection.

## Composer recents

For OpenCode sessions, choose **Remove from recent sessions** in the composer’s
**Session context actions** menu. The current tab switches to the most recent
remaining session in its workspace, or starts a fresh chat if none remain.

The existing `sessions` row stores a dismissal timestamp. Recents exclude
dismissed rows before applying the menu limit. Conversation history, session
links, and `/session list` still include dismissed sessions. If you reopen a
dismissed session directly, it is shown as the current session while open.
