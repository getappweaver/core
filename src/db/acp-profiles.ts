import { z } from 'zod';

import type { CoreDb } from './shared';

export const AcpProfileSourceSchema = z.enum(['builtin', 'custom']);
export type AcpProfileSource = z.infer<typeof AcpProfileSourceSchema>;

export type AcpProfileRecord = {
  alias: string;
  title: string;
  executable: string;
  args: string[];
  source: AcpProfileSource;
  enabled: boolean;
  userModified: boolean;
  updatedAt: number;
};

type AcpProfileRow = {
  alias: string;
  title: string;
  executable: string;
  args_json: string;
  source: string;
  enabled: number;
  user_modified: number;
  updated_at: number;
};

const ArgsArraySchema = z.array(z.string());

function parseArgsJson(raw: string): string[] {
  try {
    const parsed = ArgsArraySchema.safeParse(JSON.parse(raw));

    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function rowToRecord(row: AcpProfileRow): AcpProfileRecord {
  const source = AcpProfileSourceSchema.safeParse(row.source);

  return {
    alias: row.alias,
    title: row.title,
    executable: row.executable,
    args: parseArgsJson(row.args_json),
    source: source.success ? source.data : 'custom',
    enabled: row.enabled === 1,
    userModified: row.user_modified === 1,
    updatedAt: row.updated_at,
  };
}

export function createAcpProfilesTable(db: CoreDb): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS acp_profiles (
      alias TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      executable TEXT NOT NULL,
      args_json TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL DEFAULT 'custom',
      enabled INTEGER NOT NULL DEFAULT 1,
      user_modified INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    )
  `);
}

export function listStoredAcpProfiles(db: CoreDb): AcpProfileRecord[] {
  const rows = db
    .prepare<AcpProfileRow, []>(
      `SELECT alias, title, executable, args_json, source, enabled, user_modified, updated_at
       FROM acp_profiles
       ORDER BY alias ASC`,
    )
    .all();

  return rows.map(rowToRecord);
}

type GetStoredAcpProfileProps = {
  db: CoreDb;
  alias: string;
};

export function getStoredAcpProfile({
  db,
  alias,
}: GetStoredAcpProfileProps): AcpProfileRecord | null {
  const row = db
    .prepare<AcpProfileRow, [string]>(
      `SELECT alias, title, executable, args_json, source, enabled, user_modified, updated_at
       FROM acp_profiles
       WHERE alias = ?`,
    )
    .get(alias);

  return row ? rowToRecord(row) : null;
}

export type UpsertStoredAcpProfileProps = {
  db: CoreDb;
  alias: string;
  title: string;
  executable: string;
  args: string[];
  source: AcpProfileSource;
  enabled: boolean;
  userModified: boolean;
};

export function upsertStoredAcpProfile({
  db,
  alias,
  title,
  executable,
  args,
  source,
  enabled,
  userModified,
}: UpsertStoredAcpProfileProps): AcpProfileRecord {
  const updatedAt = Math.floor(Date.now() / 1_000);
  const argsJson = JSON.stringify(args);

  db.run(
    `INSERT INTO acp_profiles (
      alias, title, executable, args_json, source, enabled, user_modified, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(alias) DO UPDATE SET
      title = excluded.title,
      executable = excluded.executable,
      args_json = excluded.args_json,
      source = excluded.source,
      enabled = excluded.enabled,
      user_modified = excluded.user_modified,
      updated_at = excluded.updated_at`,
    [
      alias,
      title,
      executable,
      argsJson,
      source,
      enabled ? 1 : 0,
      userModified ? 1 : 0,
      updatedAt,
    ],
  );

  return {
    alias,
    title,
    executable,
    args,
    source,
    enabled,
    userModified,
    updatedAt,
  };
}

type SetStoredAcpProfileEnabledProps = {
  db: CoreDb;
  alias: string;
  enabled: boolean;
};

export function setStoredAcpProfileEnabled({
  db,
  alias,
  enabled,
}: SetStoredAcpProfileEnabledProps): AcpProfileRecord | null {
  const updatedAt = Math.floor(Date.now() / 1_000);

  const result = db.run(
    `UPDATE acp_profiles
     SET enabled = ?, user_modified = 1, updated_at = ?
     WHERE alias = ?`,
    [enabled ? 1 : 0, updatedAt, alias],
  );

  if (result.changes === 0) {
    return null;
  }

  return getStoredAcpProfile({ db, alias });
}

type DeleteStoredAcpProfileProps = {
  db: CoreDb;
  alias: string;
};

export function deleteStoredAcpProfile({
  db,
  alias,
}: DeleteStoredAcpProfileProps): boolean {
  const result = db.run('DELETE FROM acp_profiles WHERE alias = ?', [alias]);

  return result.changes > 0;
}
