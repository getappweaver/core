import { createBackend } from '@src/backends/factory';
import { opencodeRuntimeController } from '@src/backends/opencode-runtime-controller';
import type { AiModelSourceContextUsage } from '@src/capabilities/ai-model-source.v1';
import type {
  ModelSourceOption,
  ModelSourceSnapshot,
} from '@src/core/model-source';
import { createModelSourceCoordinator } from '@src/core/model-source';
import {
  getAgentBackend,
  getInterventionMode,
  getModelOverride,
  getWorkspaceTarget,
  type AgentBackendName,
  type WorkspaceTarget,
} from '@src/db';
import {
  getOrCreateCurrentSession,
  listComposerRecentSessions,
  type AppWeaverSession,
} from '@src/session';

import type { WebRouteContext } from './routes';
import {
  getSessionRunView,
  isSessionRunning,
  type SessionRunView,
} from './session-runs';
import { getSelectedWebSessionId } from './session-selection';

export type ComposerAiState = {
  backend: AgentBackendName;
  interventionAvailable: boolean;
  interventionEnabled: boolean;
  currentSessionId: string | null;
  workspace: WorkspaceTarget;
  sessionRunning: boolean;
  runControl?: SessionRunView;
  currentSessionTitle: string | null;
  recentSessions: AppWeaverSession[];
  modelSource: ModelSourceSnapshot;
  modelSources: ModelSourceOption[];
  contextStats: AiModelSourceContextUsage | null;
};

const inFlightComposerAiState = new Map<string, Promise<ComposerAiState>>();

export function getComposerAiState(
  ctx: WebRouteContext,
  selectedSessionId: string | null = null,
): Promise<ComposerAiState> {
  const workspace = getWorkspaceTarget(ctx.seenDb);
  const dedupeKey = `${workspace}:${selectedSessionId ?? 'current'}`;

  const inFlight = inFlightComposerAiState.get(dedupeKey);

  if (inFlight) {
    return inFlight;
  }

  const promise = (async (): Promise<ComposerAiState> => {
    const backendName = getAgentBackend(ctx.seenDb);
    const cwd = workspace === 'appweaver' ? ctx.dmBotRoot : ctx.parentOfBotRoot;

    const selected = getSelectedWebSessionId(
      ctx.seenDb,
      selectedSessionId,
      workspace,
    );

    const currentSessionId = selected
      ? selected
      : await getOrCreateCurrentSession({
          db: ctx.seenDb,
          backend: createBackend({
            backendName,
            dmBotRoot: ctx.dmBotRoot,
          }),
          cwd,
          workspace,
          selection: 'web',
        });

    let modelSource: ModelSourceSnapshot;
    let modelSources: ModelSourceOption[];
    let runtimeRunning = true;

    if (backendName === 'pi') {
      const piBackend = createBackend({
        backendName: 'pi',
        dmBotRoot: ctx.dmBotRoot,
      });

      const available = await piBackend.availableModels().catch(() => []);
      const selectedModelId = getModelOverride(ctx.seenDb, 'pi');

      const effectiveModelId = selectedModelId ?? available[0] ?? 'pi/default';

      modelSource = {
        providerId: 'pi',
        state: {
          sourceId: 'pi',
          title: 'Pi SDK',
          active: true,
          transitionState: 'stable',
          health: { status: 'healthy' },
          selectedModelId,
          effectiveModelId,
          fallbackReason: selectedModelId ? 'selected' : 'backend-default',
          catalogRevision: 'pi-sdk',
        },
        models: available.map((id) => {
          const slashIdx = id.indexOf('/');
          const group = slashIdx > 0 ? id.slice(0, slashIdx) : 'pi';

          return {
            id,
            label: id,
            description: null,
            group,
            contextWindowTokens: null,
            inputModalities: ['text'],
            outputModalities: ['text'],
            features: [],
            privacy: null,
            price: null,
            favorite: false,
            lastUsedAt: null,
            availability: { status: 'available' as const },
          };
        }),
      };

      modelSources = [
        {
          providerId: 'pi',
          alias: 'pi',
          title: 'Pi SDK',
          active: true,
          health: { status: 'healthy' },
        },
      ];
    } else {
      const coordinator = createModelSourceCoordinator(ctx.seenDb);

      modelSource = await coordinator.getSnapshotForSession({
        workspaceTarget: workspace,
        backend: 'opencode',
        sessionId: currentSessionId,
      });

      modelSources = await coordinator.listSources(
        workspace,
        modelSource,
        currentSessionId,
      );

      const runtime = opencodeRuntimeController.status();

      runtimeRunning = runtime.state === 'running';

      if (!runtimeRunning) {
        modelSource.state.transitionState =
          runtime.state === 'failed' ? 'failed' : 'pending';

        modelSource.state.health =
          runtime.state === 'failed'
            ? {
                status: 'unavailable',
                message: runtime.lastError ?? 'OpenCode restart failed.',
              }
            : {
                status: 'degraded',
                message: 'Waiting for OpenCode configuration restart.',
              };
      }
    }

    const contextStats =
      backendName === 'opencode' && currentSessionId && runtimeRunning
        ? await createModelSourceCoordinator(ctx.seenDb)
            .getContextUsage({
              workspaceTarget: workspace,
              backend: 'opencode',
              providerId: modelSource.providerId,
              sessionId: currentSessionId,
              modelId: modelSource.state.effectiveModelId,
            })
            .catch(() => null)
        : null;

    // Read titles after asynchronous model/context lookups so a slow state
    // refresh cannot overwrite a title notification with an older title.
    const recentSessions = listComposerRecentSessions({
      db: ctx.seenDb,
      workspace,
      limit: 5,
    });

    const selectedRow = ctx.seenDb
      .prepare('SELECT title FROM sessions WHERE id = ?')
      .get(currentSessionId) as { title: string | null } | undefined;

    const currentSessionTitle =
      recentSessions.find((session) => session.id === currentSessionId)
        ?.title ??
      selectedRow?.title ??
      null;

    return {
      backend: backendName,
      interventionAvailable:
        backendName === 'opencode' && ctx.attachUrl === null,
      interventionEnabled: getInterventionMode(ctx.seenDb),
      currentSessionId,
      workspace,
      sessionRunning: isSessionRunning(currentSessionId),
      runControl: getSessionRunView(currentSessionId),
      currentSessionTitle,
      recentSessions,
      modelSource,
      modelSources,
      contextStats,
    };
  })().finally(() => {
    inFlightComposerAiState.delete(dedupeKey);
  });

  inFlightComposerAiState.set(dedupeKey, promise);

  return promise;
}
