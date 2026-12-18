import { createModelSourceCoordinator } from '@src/core/model-source';
import { getWorkspaceTarget } from '@src/db';
import type { WebHandlerResult } from '@src/web/ui-schema';

import { handleError, type RouteCommandContext } from '../../dispatch';
import { appendStatusBlock } from '../../shared/with-status';

import { renderAiModelCli } from './renderers/cli';
import { buildAiModelRepresentation } from './representation';

export async function handleAiModel(
  ctx: RouteCommandContext,
): Promise<WebHandlerResult> {
  return handleError(async () => {
    const backendName = 'opencode' as const;
    const coordinator = createModelSourceCoordinator(ctx.seenDb);
    const workspace = getWorkspaceTarget(ctx.seenDb);

    const sessionId = ctx.sessionId;
    const selected = ctx.args[1] ?? null;

    const currentOverride = selected
      ? null
      : sessionId
        ? (
            await coordinator.getSnapshotForSession({
              workspaceTarget: workspace,
              backend: backendName,
              sessionId,
            })
          ).state.selectedModelId
        : (await coordinator.getSnapshot(workspace, backendName)).state
            .selectedModelId;

    const rep = buildAiModelRepresentation({
      backendName,
      selected,
      currentOverride,
    });

    if (rep.data.view === 'cleared') {
      if (sessionId) {
        await coordinator.selectModelForSession({
          workspaceTarget: workspace,
          backend: backendName,
          sessionId,
          modelId: null,
        });
      } else {
        await coordinator.selectModel(workspace, backendName, null);
      }
    }

    if (rep.data.view === 'set') {
      if (sessionId) {
        await coordinator.selectModelForSession({
          workspaceTarget: workspace,
          backend: backendName,
          sessionId,
          modelId: rep.data.modelId,
        });
      } else {
        await coordinator.selectModel(workspace, backendName, rep.data.modelId);
      }
    }

    const out = renderAiModelCli(rep, { prefix: ctx.prefix });

    return appendStatusBlock(ctx, out);
  }, 'Failed to set model');
}
