import {
  NotificationInputSchema,
  type InboxNotification,
  type NotificationInbox,
  type NotificationInput,
} from '@src/web/notification-types';

import type { CoreDb } from './shared';

export function createNotificationsTable(db: CoreDb): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recipient TEXT NOT NULL,
      source TEXT NOT NULL,
      dedupe_key TEXT,
      content TEXT NOT NULL,
      dismissible INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      closed_at INTEGER,
      UNIQUE (recipient, source, dedupe_key)
    )
  `);

  db.run(`
    CREATE INDEX IF NOT EXISTS notifications_open_by_recipient
      ON notifications (recipient, created_at DESC, id DESC) WHERE closed_at IS NULL
  `);
}

export type NotificationRecipient = { db: CoreDb; recipient: string };
export type NotificationSource = NotificationRecipient & { source: string };

export function insertNotification(
  { db, recipient, source }: NotificationSource,
  input: NotificationInput,
): { id: string; created: boolean } {
  const data = NotificationInputSchema.parse(input);
  const id = crypto.randomUUID();

  const result = db.run(
    `
    INSERT INTO notifications (id, recipient, source, dedupe_key, content, dismissible, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (recipient, source, dedupe_key) DO NOTHING
  `,
    [
      id,
      recipient,
      source,
      data.dedupeKey ?? null,
      JSON.stringify({
        title: data.title,
        body: data.body,
        action: data.action,
        actions: data.actions,
      }),
      data.dismissible === false ? 0 : 1,
      Date.now(),
    ],
  );

  if (result.changes > 0) {
    return { id, created: true };
  }

  const existing = db
    .query<{ id: string }, [string, string, string | null]>(
      `
    SELECT id FROM notifications WHERE recipient = ? AND source = ? AND dedupe_key = ?
  `,
    )
    .get(recipient, source, data.dedupeKey ?? null);

  if (!existing) {
    throw new Error('Could not locate the existing notification');
  }

  return { id: existing.id, created: false };
}

export function readNotificationInbox({
  db,
  recipient,
}: NotificationRecipient): NotificationInbox {
  const rows = db
    .query<
      {
        id: string;
        source: string;
        content: string;
        dismissible: number;
        created_at: number;
        total: number;
      },
      [string]
    >(
      `
    SELECT id, source, content, dismissible, created_at,
      (SELECT count(*) FROM notifications WHERE recipient = ?1 AND closed_at IS NULL) AS total
    FROM notifications WHERE recipient = ?1 AND closed_at IS NULL
    ORDER BY created_at DESC, id DESC LIMIT 50
  `,
    )
    .all(recipient);

  const items = rows.map((row): InboxNotification => {
    const { title, body, action, actions } = NotificationInputSchema.parse(
      JSON.parse(row.content),
    );

    return {
      id: row.id,
      source: row.source,
      createdAt: row.created_at,
      dismissible: row.dismissible === 1,
      title,
      body,
      action,
      actions,
    };
  });

  return { count: rows[0]?.total ?? 0, items };
}

export function dismissNotification(
  { db, recipient }: NotificationRecipient,
  id: string,
): boolean {
  return (
    db.run(
      `
    UPDATE notifications SET closed_at = ?
    WHERE id = ? AND recipient = ? AND closed_at IS NULL AND dismissible = 1
  `,
      [Date.now(), id, recipient],
    ).changes > 0
  );
}

export function closeSourceNotification(
  { db, recipient, source }: NotificationSource,
  dedupeKey: string,
): boolean {
  return (
    db.run(
      `
    UPDATE notifications SET closed_at = ?
    WHERE recipient = ? AND source = ? AND dedupe_key = ? AND closed_at IS NULL
  `,
      [Date.now(), recipient, source, dedupeKey],
    ).changes > 0
  );
}
