import { Database } from 'bun:sqlite';

import { createConnectionsTable } from '../nostr/connections';
import { CORE_DB_PATH, RESTART_REQUESTED_PATH } from '../paths';
import { createWorkspaceSkillsTable } from '../skills/manager';
import { createTimelineTables } from '../timeline/db';
import { createWebPushSubscriptionTables } from '../web/push-subscriptions';

import { createAcpProfilesTable } from './acp-profiles';
import { createModelSourceTables } from './model-source';
import { createNotificationsTable } from './notifications';
import { createRoutstrIndexTables } from './routstr-index';
import type { CoreDb } from './shared';
import { createToolInvocationRulesTable } from './tool-invocation-rules';
import { createWorkspaceInstructionsTable } from './workspace-instructions';
import { createWotTables } from './wot';

export { CORE_DB_PATH as SEEN_DB_PATH, RESTART_REQUESTED_PATH };

export function openCoreDb(): CoreDb {
  const db = new Database(CORE_DB_PATH);
  db.run('PRAGMA foreign_keys = ON');
  db.run('PRAGMA journal_mode=WAL');
  db.run('PRAGMA busy_timeout=5000');
  db.run('CREATE TABLE IF NOT EXISTS seen_events (id TEXT PRIMARY KEY)');

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      backend TEXT NOT NULL DEFAULT 'opencode',
      acp_provider_id TEXT,
      acp_native_session_id TEXT,
      acp_context_tokens_used INTEGER,
      acp_context_tokens_limit INTEGER,
      acp_model_id TEXT,
      acp_thought_level TEXT,
      acp_mode TEXT,
      parent_session_id TEXT,
      workspace TEXT,
      updated_at INTEGER,
      title TEXT,
      title_origin TEXT NOT NULL DEFAULT 'manual',
      hidden_from_recents_at INTEGER,
      last_read_message_created_at INTEGER,
      last_read_message_id TEXT
    )
  `);

  try {
    db.run(
      "ALTER TABLE sessions ADD COLUMN backend TEXT NOT NULL DEFAULT 'opencode'",
    );
  } catch {
    /* Column already exists */
  }

  for (const column of [
    'acp_provider_id TEXT',
    'acp_native_session_id TEXT',
    'acp_context_tokens_used INTEGER',
    'acp_context_tokens_limit INTEGER',
    'acp_model_id TEXT',
    'acp_thought_level TEXT',
    'acp_mode TEXT',
    'parent_session_id TEXT',
    'workspace TEXT',
    'updated_at INTEGER',
    'title TEXT',
    "title_origin TEXT NOT NULL DEFAULT 'manual'",
    'hidden_from_recents_at INTEGER',
    'last_read_message_created_at INTEGER',
    'last_read_message_id TEXT',
  ]) {
    try {
      db.run(`ALTER TABLE sessions ADD COLUMN ${column}`);
    } catch {
      /* Column already exists */
    }
  }

  db.run(
    'CREATE INDEX IF NOT EXISTS sessions_parent_session_idx ON sessions (parent_session_id)',
  );

  const sessionColumns = db
    .query('PRAGMA table_info(sessions)')
    .all() as Array<{ name: string }>;

  if (sessionColumns.some((column) => column.name === 'execution_policy')) {
    db.run('ALTER TABLE sessions DROP COLUMN execution_policy');
  }

  db.run(
    "UPDATE sessions SET backend = 'opencode' WHERE backend IN ('cursor', 'cursor-sdk')",
  );

  db.run(
    "UPDATE sessions SET backend = 'opencode' WHERE backend = 'opencode-sdk'",
  );

  db.run('CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT)');

  db.run("UPDATE state SET value = 'opencode' WHERE key = 'agent_backend'");

  db.run(
    "UPDATE state SET value = 'opencode' WHERE key = 'agent_backend' AND value = 'opencode-sdk'",
  );

  db.run(`
    CREATE TABLE IF NOT EXISTS session_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS spend_log (
      id             INTEGER PRIMARY KEY,
      ts             INTEGER NOT NULL,
      provider       TEXT NOT NULL,
      mint_url       TEXT NOT NULL,
      budget_msats   INTEGER NOT NULL,
      refund_msats   INTEGER NOT NULL DEFAULT 0,
      spent_msats    INTEGER NOT NULL,
      fee_msats      INTEGER NOT NULL DEFAULT 0,
      model          TEXT,
      session_id     TEXT,
      prompt_prefix  TEXT,
      type           TEXT NOT NULL DEFAULT 'run'
    )
  `);

  createConnectionsTable(db as CoreDb);
  createTimelineTables(db as CoreDb);
  createWotTables(db as CoreDb);
  createRoutstrIndexTables(db as CoreDb);
  createWebPushSubscriptionTables(db as CoreDb);
  createWorkspaceSkillsTable(db as CoreDb);
  createWorkspaceInstructionsTable(db as CoreDb);
  createToolInvocationRulesTable(db as CoreDb);
  createModelSourceTables(db as CoreDb);
  createNotificationsTable(db as CoreDb);
  createAcpProfilesTable(db as CoreDb);

  db.run(
    "UPDATE sessions SET acp_provider_id = 'core:acp:agy' WHERE acp_provider_id = 'appweaver-agy-plugin/acp-profile/v1'",
  );

  return db as CoreDb;
}

export function alreadyHaveEvent(db: CoreDb): (id: string) => boolean {
  const stmt = db.prepare('SELECT 1 FROM seen_events WHERE id = ?');

  return (id: string) => stmt.get(id) !== null;
}

export function markSeen(db: CoreDb, id: string): void {
  db.run('INSERT OR IGNORE INTO seen_events (id) VALUES (?)', [id]);
}
