# In-app notifications

AppWeaver stores notifications in its core SQLite database. The bell beside the profile control shows the number of open notifications across chat sessions. The inbox shows the latest 50. Opening a notification or its resource leaves it open; **Dismiss** closes an informational notification. An app can instead keep an actionable notification open until it has handled the underlying work.

Installed apps can use `PluginContext.notifications`; CLI and registered agent tool implementations receive the same scoped publisher as `AiExecuteToolProps.notifications`. The publisher is optional for compatibility with older hosts and isolated app fixtures. It is scoped to the installed app and the AppWeaver owner.

```ts
await notifications.publish({
  title: 'Report ready',
  body: 'The scheduled report has finished.',
  dedupeKey: 'report:123:ready',
  action: { label: 'Open report', address: reportResourceAddress },
});
```

The optional primary `action` uses the same typed [`resource-view:v1` address](UNIVERSAL_SEARCH.md) as Universal Search. Apps own the resource and its view. Apps can add up to three `actions: [{ label, action }]` buttons alongside it. Each button runs a standard [`WebAction`](WEB_RENDERER.md) in the authenticated client. Clicking a button does not dismiss the notice; the owning app still decides when the work is resolved. Set `dismissible: false` and provide a `dedupeKey` for a notice the app will later close with `notifications.close(dedupeKey)`. Reusing a key returns the existing notification ID and content remains as originally published, including after it closes; use a new key for a new occurrence.

In the web inbox, notifications render as compact expandable tree rows showing the title, source, and summary (with inline `**bold**` emphasis) without action clutter while collapsed. Items belonging to the currently active chat session are highlighted with a warning accent bar and a **THIS SESSION** badge, and omit the redundant **Open Session** button. Expanding a row lazy-loads its primary `resource-view:v1` view inline alongside any remaining actions and **Dismiss**. Decision actions run in place so resolved items disappear without closing the inbox; navigation actions such as **Open Session** close the inbox and switch directly to the target view.

Call the publisher after committing the app data that the notice references. The publisher commits the notification before emitting an invalidation and flushes the CLI bridge immediately, so a tool may keep running after the notice becomes visible. Authenticated browser and paired Companion connections get an initial inbox snapshot and live updates. Reconnect reads the database again. The inbox does not store or adjudicate app-specific drafts. See [session-linked draft reviews](SESSION_LINKED_DRAFTS.md) for how review workflows use it.

The web inbox also includes actionable notices for live agent question forms, even when the user is already viewing the asking session. Expanding a question notice loads the interactive form inline alongside **Open Session**, without switching chats. Opening the form does not clear the notice; an accepted answer, backend withdrawal, or the end of the owning turn does. These entries are tied to a live run and are not stored in SQLite; a stopped run or host restart does not leave an actionable stale question. The core session directory lets apps display shortcuts to the same open questions.

The question form shows **Sending…** until the backend accepts the answer. It then shows **Answer submitted**. If the answer fails, the form keeps the user's input and shows the error in place.
