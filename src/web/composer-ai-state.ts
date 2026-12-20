import { getAcpSessionState, listAcpProfiles } from '@src/backends/acp';
import type { AcpConfigSelectOption } from '@src/backends/acp-models';
import {
  getAcpSession,
  getAcpSessionContextUsage,
  saveAcpSessionContextUsage,
} from '@src/backends/acp-sessions';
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
  getState,
  getWorkspaceTarget,
  webSessionStateKey,
  type AgentBackendName,
  type WorkspaceTarget,
} from '@src/db';
import {
  getAppWeaverSessionTitle,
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
  backend: AgentBackendName | 'acp';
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
  acpOptions?: {
    thoughtLevel: AcpConfigSelectOption | null;
    mode: AcpConfigSelectOption | null;
  } | null;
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
      selectedSessionId ?? getState(ctx.seenDb, webSessionStateKey(workspace)),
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

    const acp = getAcpSession({
      db: ctx.seenDb,
      id: currentSessionId,
      workspace,
    });

    if (acp) {
      const profile = listAcpProfiles().find(
        ({ providerId }) => providerId === acp.providerId,
      );

      const sessionState = await getAcpSessionState({ ...acp, cwd })
        .then((state) => ({
          options: state.modelOptions,
          thoughtLevel: state.thoughtLevel,
          mode: state.mode,
          contextUsage: state.contextUsage,
          error: null,
        }))
        .catch((error: unknown) => ({
          options: null,
          thoughtLevel: null,
          mode: null,
          contextUsage: null,
          error:
            error instanceof Error
              ? error.message
              : 'ACP model choices are unavailable.',
        }));

      const { options, thoughtLevel, mode, contextUsage, error } = sessionState;

      if (contextUsage) {
        saveAcpSessionContextUsage({
          db: ctx.seenDb,
          id: currentSessionId,
          used: contextUsage.tokensTotal,
          size: contextUsage.contextLimit,
        });
      }

      const contextStats =
        contextUsage ??
        getAcpSessionContextUsage({
          db: ctx.seenDb,
          id: currentSessionId,
        });

      return {
        backend: 'acp',
        interventionAvailable: false,
        interventionEnabled: false,
        currentSessionId,
        workspace,
        sessionRunning: isSessionRunning(currentSessionId),
        runControl: getSessionRunView(currentSessionId),
        currentSessionTitle: getAppWeaverSessionTitle(
          ctx.seenDb,
          currentSessionId,
        ),
        recentSessions: listComposerRecentSessions({
          db: ctx.seenDb,
          workspace,
          limit: 5,
        }),
        modelSource: {
          providerId: acp.providerId,
          state: {
            sourceId: acp.providerId,
            title: profile?.source.title ?? 'ACP profile unavailable',
            active: true,
            transitionState: 'stable',
            health: profile
              ? error
                ? { status: 'degraded', message: error }
                : { status: 'healthy' }
              : {
                  status: 'unavailable',
                  message: 'ACP profile is unavailable.',
                },
            selectedModelId: options?.currentModelId ?? null,
            effectiveModelId: options?.currentModelId ?? 'default',
            fallbackReason: options ? 'selected' : 'backend-default',
            catalogRevision: Bun.hash(
              JSON.stringify(options?.models ?? []),
            ).toString(),
          },
          models: (options?.models ?? []).map((model) => ({
            ...model,
            contextWindowTokens: null,
            inputModalities: [],
            outputModalities: [],
            features: [],
            price: null,
            privacy: null,
            favorite: false,
            lastUsedAt: null,
            availability: { status: 'available' },
          })),
        },
        modelSources: [],
        acpOptions: {
          thoughtLevel,
          mode,
        },
        contextStats,
      };
    }

    let runtimeRunning = true;

    const coordinator = createModelSourceCoordinator(ctx.seenDb);

    const modelSource = await coordinator.getSnapshotForSession({
      workspaceTarget: workspace,
      backend: 'opencode',
      sessionId: currentSessionId,
    });

    const modelSources = await coordinator.listSources(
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

    const contextStats =
      currentSessionId && runtimeRunning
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
      interventionAvailable: ctx.attachUrl === null,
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
