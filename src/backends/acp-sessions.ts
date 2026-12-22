import type { CoreDb, WorkspaceTarget } from '@src/db';

import {
  closeAcpSession,
  forkAcpLiveSession,
  saveLiveAcpSessionConfig,
  startAcpSession,
  toAcpContextUsage,
  type AcpBackendBinding,
  type AcpContextUsage,
} from './acp';
import { normalizeAcpProviderId } from './acp-profiles';

type CreateAcpSessionProps = AcpBackendBinding & { db: CoreDb };

/** Persist a binding only after the agent successfully opens its session. */
export async function createAcpSession({
  db,
  providerId,
  workspace,
  cwd,
}: CreateAcpSessionProps): Promise<string> {
  const { id, nativeId } = await startAcpSession({
    providerId,
    workspace,
    cwd,
  });

  const now = Math.floor(Date.now() / 1_000);

  try {
    db.run(
      `INSERT INTO sessions (
        id, created_at, backend, workspace, updated_at, last_read_message_created_at,
        last_read_message_id, acp_provider_id, acp_native_session_id
      ) VALUES (?, ?, 'acp', ?, ?, 0, '', ?, ?)`,
      [id, now, workspace, now, providerId, nativeId],
    );
  } catch (error) {
    closeAcpSession(id);
    throw error;
  }

  return id;
}

type ForkAcpSessionProps = {
  db: CoreDb;
  parentSessionId: string;
  providerId: string;
  nativeId: string;
  workspace: WorkspaceTarget;
  cwd: string;
  title: string | null;
};

export async function forkAcpSession({
  db,
  parentSessionId,
  providerId,
  nativeId,
  workspace,
  cwd,
  title,
}: ForkAcpSessionProps): Promise<string> {
  const {
    id,
    nativeId: forkedNativeId,
    contextUsage,
  } = await forkAcpLiveSession({
    id: parentSessionId,
    providerId,
    nativeId,
    workspace,
    cwd,
  });

  const parentUsage =
    contextUsage ?? getAcpSessionContextUsage({ db, id: parentSessionId });

  const now = Math.floor(Date.now() / 1_000);

  try {
    db.run(
      `INSERT INTO sessions (
        id, created_at, backend, parent_session_id, workspace, updated_at,
        title, title_origin, last_read_message_created_at, last_read_message_id,
        acp_provider_id, acp_native_session_id,
        acp_context_tokens_used, acp_context_tokens_limit
      ) VALUES (?, ?, 'acp', ?, ?, ?, ?, 'auto', 0, '', ?, ?, ?, ?)`,
      [
        id,
        now,
        parentSessionId,
        workspace,
        now,
        title,
        providerId,
        forkedNativeId,
        parentUsage?.tokensTotal ?? null,
        parentUsage?.contextLimit ?? null,
      ],
    );
  } catch (error) {
    closeAcpSession(id);
    throw error;
  }

  saveLiveAcpSessionConfig(id);

  return id;
}

type GetAcpSessionProps = {
  db: CoreDb;
  id: string;
  workspace: WorkspaceTarget;
};

export function getAcpSession({ db, id, workspace }: GetAcpSessionProps) {
  const row = db
    .prepare<
      {
        providerId: string | null;
        nativeId: string | null;
      },
      [string, WorkspaceTarget]
    >(
      `SELECT acp_provider_id AS providerId, acp_native_session_id AS nativeId
     FROM sessions WHERE id = ? AND workspace = ? AND backend = 'acp'`,
    )
    .get(id, workspace);

  if (!row) {
    return null;
  }

  const { providerId, nativeId } = row;

  if (!providerId || !nativeId) {
    throw new Error('ACP session is missing its profile binding.');
  }

  return {
    id,
    workspace,
    providerId: normalizeAcpProviderId(providerId),
    nativeId,
  };
}

type SaveAcpSessionContextUsageProps = {
  db: CoreDb;
  id: string;
  used: number;
  size: number | null;
};

export function saveAcpSessionContextUsage({
  db,
  id,
  used,
  size,
}: SaveAcpSessionContextUsageProps): void {
  const normalizedUsed = Math.max(0, Math.round(used));
  const normalizedLimit = size !== null && size > 0 ? Math.round(size) : null;

  db.run(
    `UPDATE sessions
     SET acp_context_tokens_used = ?, acp_context_tokens_limit = ?
     WHERE id = ? AND backend = 'acp'`,
    [normalizedUsed, normalizedLimit, id],
  );
}

type GetAcpSessionContextUsageProps = {
  db: CoreDb;
  id: string;
};

export function getAcpSessionContextUsage({
  db,
  id,
}: GetAcpSessionContextUsageProps): AcpContextUsage | null {
  const row = db
    .prepare<
      {
        used: number | null;
        size: number | null;
      },
      [string]
    >(
      `SELECT acp_context_tokens_used AS used, acp_context_tokens_limit AS size
       FROM sessions WHERE id = ? AND backend = 'acp'`,
    )
    .get(id);

  if (row?.used == null) {
    return null;
  }

  return toAcpContextUsage({ used: row.used, size: row.size });
}
