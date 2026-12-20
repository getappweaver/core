import { runAcpTurn } from '@src/backends/acp';
import {
  getAcpSession,
  saveAcpSessionContextUsage,
} from '@src/backends/acp-sessions';
import { buildActiveRuntimeContext } from '@src/backends/agent-runtime-context';
import type { AgentStreamChunk } from '@src/backends/agent-stream-chunk';
import { createBackend } from '@src/backends/factory';
import { opencodeRuntimeController } from '@src/backends/opencode-runtime-controller';
import { getOutputString } from '@src/backends/types';
import { readAgentsInstructions } from '@src/core/agent-instructions';
import { createModelSourceCoordinator } from '@src/core/model-source';
import {
  getAgentBackend,
  getModelOverride,
  getWorkspaceInstructions,
  getWorkspaceTarget,
} from '@src/db';
import { debug } from '@src/logger';
import { assertWebSession, getAppWeaverSessionTitle } from '@src/session';

import type { WebRouteContext } from './routes';

export type RunWebChatProps = {
  ctx: WebRouteContext;
  content: string;
  sessionId: string;
  onSessionReady: ((sessionId: string) => void) | null;
  onStreamChunk: ((chunk: AgentStreamChunk) => void) | null;
  streamAbortSignal: AbortSignal | null;
  modelSelection?: { modelId: string; providerId: string };
};

export async function runWebChat(
  props: RunWebChatProps,
): Promise<{ output: string; sessionId: string }> {
  const {
    ctx,
    content,
    sessionId,
    onSessionReady,
    onStreamChunk,
    streamAbortSignal,
  } = props;

  const workspace = getWorkspaceTarget(ctx.seenDb);
  const cwd = workspace === 'appweaver' ? ctx.dmBotRoot : ctx.parentOfBotRoot;
  const acp = getAcpSession({ db: ctx.seenDb, id: sessionId, workspace });

  const buildRunContext = (
    activeBackendName: 'opencode' | 'acp',
  ): {
    runtimeContext: string;
    workspaceInstructions: string;
    agentsInstructions: string | null;
    extraInstructions: null;
  } => ({
    runtimeContext: buildActiveRuntimeContext({
      backendName: activeBackendName,
      dmBotRoot: ctx.dmBotRoot,
      cwd,
      sessionId,
      sessionTitle: getAppWeaverSessionTitle(ctx.seenDb, sessionId),
    }),
    workspaceInstructions: getWorkspaceInstructions(ctx.seenDb, workspace)
      .instructions,
    agentsInstructions:
      workspace === 'appweaver'
        ? readAgentsInstructions({
            workspaceTarget: workspace,
            dmBotRoot: ctx.dmBotRoot,
            parentOfBotRoot: ctx.parentOfBotRoot,
          })
        : null,
    extraInstructions: null,
  });

  if (acp) {
    const result = await runAcpTurn({
      binding: {
        ...acp,
        cwd,
      },
      content,
      context: buildRunContext('acp'),
      signal: streamAbortSignal,
      onChunk: onStreamChunk,
      onContextUsage: (usage) => {
        saveAcpSessionContextUsage({
          db: ctx.seenDb,
          id: sessionId,
          used: usage.tokensTotal,
          size: usage.contextLimit,
        });
      },
    });

    return { output: getOutputString(result), sessionId };
  }

  const backendName = getAgentBackend(ctx.seenDb);
  const coordinator = createModelSourceCoordinator(ctx.seenDb);

  const executeRun = async (
    prepared: {
      modelId: string;
      providerId: string;
      runtimeModelId: string | null;
    } | null,
  ): Promise<{ output: string; sessionId: string }> => {
    assertWebSession(ctx.seenDb, sessionId, workspace);

    const backend = createBackend({
      backendName,
      dmBotRoot: ctx.dmBotRoot,
    });

    onSessionReady?.(sessionId);

    debug('web chat handing prompt to backend', {
      backend: backendName,
      sessionId,
      contentLength: content.length,
      contentPreview: content.slice(0, 120),
      aborted: streamAbortSignal?.aborted ?? false,
    });

    const useStream = onStreamChunk !== null && streamAbortSignal !== null;

    const modelOverride =
      prepared?.runtimeModelId ??
      props.modelSelection?.modelId ??
      getModelOverride(ctx.seenDb, backendName);

    const result = await backend.runMessage({
      sessionId,
      content,
      cwd,
      context: buildRunContext(backendName),
      modelOverride,
      onAgentStreamChunk: useStream ? onStreamChunk : null,
      streamAbortSignal: useStream ? streamAbortSignal : null,
    });

    debug('web chat backend returned', {
      backend: backendName,
      sessionId: result.sessionId,
      resultType: result.type,
      outputLength: getOutputString(result).length,
      aborted: streamAbortSignal?.aborted ?? false,
    });

    if (prepared && result.type === 'success') {
      await coordinator.recordSuccessfulUse(
        workspace,
        'opencode',
        prepared.modelId,
        prepared.providerId,
      );
    }

    return {
      output: getOutputString(result),
      sessionId: result.sessionId,
    };
  };

  return opencodeRuntimeController.withPreparedRun({
    workspace,
    prepare: async () => {
      const selection =
        props.modelSelection ??
        coordinator.getSessionRunSelection({ sessionId }) ??
        undefined;

      return coordinator.prepareRun(workspace, 'opencode', selection);
    },
    run: (prepared) => executeRun(prepared),
  });
}
