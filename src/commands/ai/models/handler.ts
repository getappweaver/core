import { createModelSourceCoordinator } from '@src/core/model-source';
import { getWorkspaceTarget, type CoreDb } from '@src/db';

import type { AiModelsRepresentation } from './representation';

type HandleAiModelsProps = {
  seenDb: CoreDb;
  dmBotRoot: string;
  attachUrl: string | null;
  sessionId: string | null;
};

export async function handleAiModels({
  seenDb,
  sessionId,
}: HandleAiModelsProps): Promise<AiModelsRepresentation> {
  const workspace = getWorkspaceTarget(seenDb);
  const coordinator = createModelSourceCoordinator(seenDb);

  const snapshot = sessionId
    ? await coordinator.getSnapshotForSession({
        workspaceTarget: workspace,
        backend: 'opencode',
        sessionId,
      })
    : await coordinator.getSnapshot(workspace, 'opencode');

  return snapshot.models.length === 0
    ? {
        kind: 'ai.models',
        version: 1,
        meta: { command: 'ai', subcommand: 'models' },
        data: { view: 'empty', backend: 'opencode' },
      }
    : {
        kind: 'ai.models',
        version: 1,
        meta: { command: 'ai', subcommand: 'models' },
        data: {
          view: 'list',
          backend: 'opencode',
          items: snapshot.models.map((model) => ({
            modelId: model.id,
            isCurrent: model.id === snapshot.state.effectiveModelId,
          })),
        },
      };
}
