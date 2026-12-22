import type { CoreDb } from '@src/db';

/** Per-session ACP choices that the agent process forgets across restarts. */
export type SavedAcpSessionConfig = {
  modelId: string | null;
  thoughtLevel: string | null;
  mode: string | null;
};

type SaveAcpSessionConfigProps = {
  db: CoreDb;
  id: string;
  config: SavedAcpSessionConfig;
};

/** Null fields keep the previously saved value instead of clearing it. */
export function saveAcpSessionConfig({
  db,
  id,
  config,
}: SaveAcpSessionConfigProps): void {
  db.run(
    `UPDATE sessions
     SET acp_model_id = COALESCE(?, acp_model_id),
         acp_thought_level = COALESCE(?, acp_thought_level),
         acp_mode = COALESCE(?, acp_mode)
     WHERE id = ? AND backend = 'acp'`,
    [config.modelId, config.thoughtLevel, config.mode, id],
  );
}

type GetSavedAcpSessionConfigProps = {
  db: CoreDb;
  id: string;
};

export function getSavedAcpSessionConfig({
  db,
  id,
}: GetSavedAcpSessionConfigProps): SavedAcpSessionConfig | null {
  const row = db
    .prepare<
      {
        modelId: string | null;
        thoughtLevel: string | null;
        mode: string | null;
      },
      [string]
    >(
      `SELECT acp_model_id AS modelId, acp_thought_level AS thoughtLevel,
              acp_mode AS mode
       FROM sessions WHERE id = ? AND backend = 'acp'`,
    )
    .get(id);

  if (!row || (!row.modelId && !row.thoughtLevel && !row.mode)) {
    return null;
  }

  return row;
}
