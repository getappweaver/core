import { z } from 'zod';

import { AcpProfileV1 } from '@src/capabilities/acp-profile.v1';
import type { CapabilityProviderSummary } from '@src/capabilities/types';
import {
  capabilityRegistry,
  createCapabilityClient,
} from '@src/core/capabilities/registry';
import type { WorkspaceTarget } from '@src/db';

import { publishAcpSessionConfigChange } from './acp-config-events';
import { extractAcpToolDiffs } from './acp-diff';
import {
  readAcpSessionConfigOptions,
  type AcpConfigSelectOption,
  type AcpModelOptions,
  type AcpSessionConfigOptions,
} from './acp-models';
import {
  cancelAcpPermissionsForSession,
  cancelAcpQuestionsForSession,
  requestAcpElicitation,
  requestAcpPermission,
} from './acp-permissions';
import {
  getCoreAcpProfilesDb,
  listActiveCoreAcpProfiles,
  normalizeAcpProviderId,
  parseCoreAcpProviderId,
  resolveCoreAcpLaunch,
} from './acp-profiles';
import {
  getSavedAcpSessionConfig,
  saveAcpSessionConfig,
  type SavedAcpSessionConfig,
} from './acp-session-config';
import { AcpStdioClient } from './acp-stdio';
import { buildAgentRuntimeContent } from './agent-runtime-context';
import type {
  AgentFileDiff,
  AgentStreamChunk,
  AgentToolCall,
} from './agent-stream-chunk';
import type { AgentRunContext, AgentRunResult, OutputSegment } from './types';

const profiles = createCapabilityClient({
  registry: capabilityRegistry,
  caller: { type: 'core', component: 'acp-backend' },
});

export function listPluginAcpProfiles(): CapabilityProviderSummary[] {
  try {
    return profiles.listProviders(AcpProfileV1.capability);
  } catch {
    return [];
  }
}

export function listAcpProfiles(): CapabilityProviderSummary[] {
  const coreProviders = listActiveCoreAcpProfiles(getCoreAcpProfilesDb());
  const seen = new Set(coreProviders.map((provider) => provider.providerId));

  const pluginProviders = listPluginAcpProfiles().filter(
    (provider) => !seen.has(provider.providerId),
  );

  return [...coreProviders, ...pluginProviders];
}

export type AcpBackendBinding = {
  providerId: string;
  workspace: WorkspaceTarget;
  cwd: string;
};

export type AcpContextUsage = {
  tokensTotal: number;
  contextLimit: number | null;
  contextPercent: number | null;
  estimated: false;
};

type ToAcpContextUsageProps = {
  used: number;
  size: number | null;
};

export function toAcpContextUsage({
  used,
  size,
}: ToAcpContextUsageProps): AcpContextUsage {
  const tokensTotal = Math.max(0, Math.round(used));
  const contextLimit = size !== null && size > 0 ? Math.round(size) : null;

  const contextPercent =
    contextLimit !== null
      ? Math.min(100, Math.max(0, (tokensTotal / contextLimit) * 100))
      : null;

  return {
    tokensTotal,
    contextLimit,
    contextPercent,
    estimated: false,
  };
}

type LiveSession = {
  peer: AcpStdioClient;
  appSessionId: string | null;
  providerId: string;
  workspace: WorkspaceTarget;
  cwd: string;
  nativeId: string;
  tools: Map<string, AgentToolCall>;
  diffs: Map<string, AgentFileDiff>;
  modelOptions: AcpModelOptions | null;
  thoughtLevel: AcpConfigSelectOption | null;
  mode: AcpConfigSelectOption | null;
  contextUsage: AcpContextUsage | null;
  onTurnUpdate: ((params: unknown) => void) | null;
  onQuestionChunk: ((chunk: AgentStreamChunk) => void) | null;
  onContextUsage: ((usage: AcpContextUsage) => void) | null;
};

const cachedProfileModelOptions = new Map<string, AcpModelOptions>();
const probingProfileModels = new Map<string, Promise<AcpModelOptions | null>>();

function profileModelCacheKey(
  providerId: string,
  workspace: WorkspaceTarget,
): string {
  return `${providerId}:${workspace}`;
}

function rememberProfileModelOptions({
  providerId,
  workspace,
  modelOptions,
}: {
  providerId: string;
  workspace: WorkspaceTarget;
  modelOptions: AcpModelOptions | null;
}): void {
  if (modelOptions) {
    cachedProfileModelOptions.set(
      profileModelCacheKey(providerId, workspace),
      modelOptions,
    );
  }
}

const ConfigUpdate = z.object({
  sessionId: z.string(),
  update: z.object({
    sessionUpdate: z.literal('config_option_update'),
    configOptions: z.unknown(),
  }),
});

const ModeUpdate = z.object({
  sessionId: z.string(),
  update: z.object({
    sessionUpdate: z.literal('current_mode_update'),
    currentModeId: z.string().min(1).max(500),
  }),
});

const UsageUpdate = z.object({
  sessionId: z.string(),
  update: z.object({
    sessionUpdate: z.literal('usage_update'),
    used: z.number().finite().nonnegative(),
    size: z.number().finite().nonnegative().nullish(),
  }),
});

const PromptUsage = z.object({
  totalTokens: z.number().finite().nonnegative().optional(),
  inputTokens: z.number().finite().nonnegative().optional(),
  cachedReadTokens: z.number().finite().nonnegative().optional(),
});

type OpenAcpSessionProps = {
  peer: AcpStdioClient;
  providerId: string;
  workspace: WorkspaceTarget;
  nativeId: string | null;
  cwd: string;
  mode: 'new' | 'load' | 'fork';
};

function readSessionConfig(session: LiveSession): SavedAcpSessionConfig {
  return {
    modelId: session.modelOptions?.currentModelId ?? null,
    thoughtLevel: session.thoughtLevel?.currentValue ?? null,
    mode: session.mode?.currentValue ?? null,
  };
}

function sessionConfigKey(session: LiveSession): string {
  return JSON.stringify(readSessionConfig(session));
}

/** Writes the live choices to the session row; no-op until a row exists. */
function persistSessionConfig(session: LiveSession): void {
  const id = session.appSessionId;
  const db = getCoreAcpProfilesDb();

  if (!id || !db) {
    return;
  }

  saveAcpSessionConfig({ db, id, config: readSessionConfig(session) });
}

/** Persists and announces a config change of a bound session. */
function announceSessionConfigChange(
  session: LiveSession,
  before: string,
): void {
  if (!session.appSessionId || sessionConfigKey(session) === before) {
    return;
  }

  persistSessionConfig(session);
  publishAcpSessionConfigChange(session.appSessionId);
}

/** Persists the live config of an already-registered session (e.g. a fork). */
export function saveLiveAcpSessionConfig(sessionId: string): void {
  const session = live.get(sessionId);

  if (session && !session.peer.isClosed) {
    persistSessionConfig(session);
  }
}

function applySessionConfigOptions(
  session: LiveSession,
  updated: AcpSessionConfigOptions,
): void {
  const before = sessionConfigKey(session);

  applyConfigOptionsToSession(session, updated);
  announceSessionConfigChange(session, before);
}

function applyConfigOptionsToSession(
  session: LiveSession,
  updated: AcpSessionConfigOptions,
): void {
  if (updated.model !== null) {
    session.modelOptions = updated.model;
  }

  session.thoughtLevel = updated.thoughtLevel;

  if (updated.mode !== null) {
    session.mode = updated.mode;
  }

  rememberProfileModelOptions({
    providerId: session.providerId,
    workspace: session.workspace,
    modelOptions: updated.model,
  });
}

async function openAcpSession({
  peer,
  providerId,
  workspace,
  nativeId,
  cwd,
  mode,
}: OpenAcpSessionProps): Promise<LiveSession> {
  let session: LiveSession | null = null;
  let earlyUpdate: z.infer<typeof ConfigUpdate> | null = null;
  let earlyUsageUpdate: z.infer<typeof UsageUpdate> | null = null;

  peer.onRequest = async (method, params) => {
    const appSessionId = session?.appSessionId;

    if (!appSessionId) {
      return { handled: false };
    }

    if (method === 'session/request_permission') {
      const result = await requestAcpPermission({
        sessionId: appSessionId,
        params,
      });

      return { handled: true, result };
    }

    if (method === 'elicitation/create') {
      if (!session?.onQuestionChunk) {
        return { handled: true, result: { action: 'decline' } };
      }

      const result = await requestAcpElicitation({
        sessionId: appSessionId,
        params,
        onChunk: session.onQuestionChunk,
      });

      return { handled: true, result };
    }

    return { handled: false };
  };

  peer.onUpdate = (params) => {
    const parsedConfig = ConfigUpdate.safeParse(params);

    if (parsedConfig.success) {
      if (!session) {
        earlyUpdate = parsedConfig.data;
      } else if (parsedConfig.data.sessionId === session.nativeId) {
        const updated = readAcpSessionConfigOptions(parsedConfig.data.update);

        if (updated !== undefined) {
          applySessionConfigOptions(session, updated);
        }
      }

      return;
    }

    const parsedMode = ModeUpdate.safeParse(params);

    if (parsedMode.success) {
      if (
        session &&
        parsedMode.data.sessionId === session.nativeId &&
        session.mode
      ) {
        const nextModeId = parsedMode.data.update.currentModeId;
        const before = sessionConfigKey(session);

        session.mode = {
          ...session.mode,
          currentValue: nextModeId,
          currentLabel:
            session.mode.options.find((entry) => entry.id === nextModeId)
              ?.label ?? nextModeId,
        };

        announceSessionConfigChange(session, before);
      }

      return;
    }

    const parsedUsage = UsageUpdate.safeParse(params);

    if (parsedUsage.success) {
      if (!session) {
        earlyUsageUpdate = parsedUsage.data;
      } else if (parsedUsage.data.sessionId === session.nativeId) {
        const nextUsage = toAcpContextUsage({
          used: parsedUsage.data.update.used,
          size: parsedUsage.data.update.size ?? null,
        });

        session.contextUsage = nextUsage;
        session.onContextUsage?.(nextUsage);
      }

      return;
    }

    session?.onTurnUpdate?.(params);
  };

  const result =
    mode === 'new'
      ? await peer.request('session/new', { cwd, mcpServers: [] })
      : mode === 'fork'
        ? await peer.request('session/fork', {
            sessionId: nativeId,
            cwd,
            mcpServers: [],
          })
        : await peer.request('session/load', {
            sessionId: nativeId,
            cwd,
            mcpServers: [],
          });

  const id =
    mode === 'load' && nativeId !== null
      ? nativeId
      : z.object({ sessionId: z.string().min(1).max(500) }).parse(result)
          .sessionId;

  const pending = earlyUpdate as z.infer<typeof ConfigUpdate> | null;
  const pendingUsage = earlyUsageUpdate as z.infer<typeof UsageUpdate> | null;

  const updated =
    pending?.sessionId === id
      ? readAcpSessionConfigOptions(pending.update)
      : undefined;

  const initialUsage =
    pendingUsage?.sessionId === id
      ? toAcpContextUsage({
          used: pendingUsage.update.used,
          size: pendingUsage.update.size ?? null,
        })
      : null;

  const parsedConfig = updated ?? readAcpSessionConfigOptions(result);
  const modelOptions = parsedConfig?.model ?? null;

  rememberProfileModelOptions({ providerId, workspace, modelOptions });

  session = {
    peer,
    appSessionId: null,
    providerId,
    workspace,
    cwd,
    nativeId: id,
    tools: new Map(),
    diffs: new Map(),
    modelOptions,
    thoughtLevel: parsedConfig?.thoughtLevel ?? null,
    mode: parsedConfig?.mode ?? null,
    contextUsage: initialUsage,
    onTurnUpdate: null,
    onQuestionChunk: null,
    onContextUsage: null,
  };

  return session;
}

async function openPeer({ providerId, workspace, cwd }: AcpBackendBinding) {
  const normalizedProviderId = normalizeAcpProviderId(providerId);

  let launch: ReturnType<
    (typeof AcpProfileV1.operations)['resolve-launch']['outputSchema']['parse']
  >;

  if (parseCoreAcpProviderId(normalizedProviderId) !== null) {
    launch = resolveCoreAcpLaunch({
      db: getCoreAcpProfilesDb(),
      providerId: normalizedProviderId,
    });
  } else {
    const resolved = await profiles.invoke({
      operation: AcpProfileV1.operations['resolve-launch'],
      provider: normalizedProviderId,
      input: { workspaceTarget: workspace },
    });

    if (resolved.status !== 'success') {
      throw new Error('ACP profile is unavailable.');
    }

    launch = resolved.output;
  }

  if (launch.status === 'unavailable') {
    throw new Error(launch.reason);
  }

  let peer: AcpStdioClient;

  try {
    peer = new AcpStdioClient(launch.launch, cwd);
  } catch {
    throw new Error(
      'Could not start the ACP executable. Check the profile settings.',
    );
  }

  try {
    const initialized = z
      .object({
        protocolVersion: z.literal(1),
        agentCapabilities: z
          .object({
            loadSession: z.boolean().optional(),
            sessionCapabilities: z
              .object({ fork: z.unknown().optional() })
              .optional(),
            session_capabilities: z
              .object({ fork: z.unknown().optional() })
              .optional(),
          })
          .optional(),
      })
      .parse(
        await peer.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: {
            elicitation: { form: {} },
          },
        }),
      );

    const caps = initialized.agentCapabilities;

    return {
      peer,
      canLoad: caps?.loadSession === true,
      canFork:
        caps?.sessionCapabilities?.fork !== undefined ||
        caps?.session_capabilities?.fork !== undefined,
    };
  } catch (error) {
    peer.close();
    throw error;
  }
}

const live = new Map<string, LiveSession>();
const running = new Set<string>();

export function closeAcpSession(sessionId: string): void {
  cancelAcpPermissionsForSession(sessionId);
  cancelAcpQuestionsForSession(sessionId);
  live.get(sessionId)?.peer.close();
  live.delete(sessionId);
}

export function disposeAcpSessions(): void {
  for (const id of live.keys()) {
    closeAcpSession(id);
  }
}

function retain(sessionId: string, session: LiveSession): void {
  for (const [id, entry] of live) {
    if (entry.peer.isClosed) {
      live.delete(id);
    }
  }

  if (live.size >= 16) {
    const idleId = [...live.keys()].find((id) => !running.has(id));

    if (!idleId) {
      session.peer.close();
      throw new Error(
        'All ACP workers are busy. Try again when a turn finishes.',
      );
    }

    closeAcpSession(idleId);
  }

  session.appSessionId = sessionId;
  live.set(sessionId, session);
}

export async function startAcpSession(binding: AcpBackendBinding): Promise<{
  id: string;
  nativeId: string;
}> {
  const { peer } = await openPeer(binding);

  try {
    const session = await openAcpSession({
      peer,
      providerId: binding.providerId,
      workspace: binding.workspace,
      nativeId: null,
      cwd: binding.cwd,
      mode: 'new',
    });

    const id = `acp_${crypto.randomUUID()}`;

    retain(id, session);

    return { id, nativeId: session.nativeId };
  } catch (error) {
    peer.close();
    throw error;
  }
}

async function syncForkedConfigFromParent(
  parent: LiveSession,
  forked: LiveSession,
): Promise<void> {
  const applyConfig = async (configId: string, value: string) => {
    const result = await forked.peer.request('session/set_config_option', {
      sessionId: forked.nativeId,
      configId,
      value,
    });

    const updated = readAcpSessionConfigOptions(result);

    if (updated !== undefined) {
      applySessionConfigOptions(forked, updated);
    }
  };

  if (
    parent.modelOptions &&
    forked.modelOptions &&
    parent.modelOptions.currentModelId !== forked.modelOptions.currentModelId &&
    forked.modelOptions.models.some(
      ({ id }) => id === parent.modelOptions?.currentModelId,
    )
  ) {
    await applyConfig(
      forked.modelOptions.configId,
      parent.modelOptions.currentModelId,
    ).catch(() => undefined);
  }

  if (
    parent.thoughtLevel &&
    forked.thoughtLevel &&
    parent.thoughtLevel.currentValue !== forked.thoughtLevel.currentValue &&
    forked.thoughtLevel.options.some(
      ({ id }) => id === parent.thoughtLevel?.currentValue,
    )
  ) {
    await applyConfig(
      forked.thoughtLevel.configId,
      parent.thoughtLevel.currentValue,
    ).catch(() => undefined);
  }

  if (
    parent.mode &&
    forked.mode &&
    parent.mode.currentValue !== forked.mode.currentValue &&
    forked.mode.options.some(({ id }) => id === parent.mode?.currentValue)
  ) {
    await applyConfig(forked.mode.configId, parent.mode.currentValue).catch(
      () => undefined,
    );
  }
}

export async function forkAcpLiveSession(binding: StoredAcpSession): Promise<{
  id: string;
  nativeId: string;
  contextUsage: AcpContextUsage | null;
}> {
  if (
    !listAcpProfiles().some(
      ({ providerId }) => providerId === binding.providerId,
    )
  ) {
    throw new Error('ACP profile is unavailable.');
  }

  const { peer, canFork } = await openPeer(binding);

  try {
    if (!canFork) {
      throw new Error('This ACP agent does not support session forking.');
    }

    const session = await openAcpSession({
      peer,
      providerId: binding.providerId,
      workspace: binding.workspace,
      nativeId: binding.nativeId,
      cwd: binding.cwd,
      mode: 'fork',
    });

    const parentLive = live.get(binding.id);

    if (parentLive && !parentLive.peer.isClosed) {
      await syncForkedConfigFromParent(parentLive, session);
    }

    const id = `acp_${crypto.randomUUID()}`;

    retain(id, session);

    return {
      id,
      nativeId: session.nativeId,
      contextUsage: session.contextUsage,
    };
  } catch (error) {
    peer.close();
    throw error;
  }
}

async function setSessionConfigOption(
  session: LiveSession,
  configId: string,
  value: string,
): Promise<void> {
  const result = await session.peer.request('session/set_config_option', {
    sessionId: session.nativeId,
    configId,
    value,
  });

  const updated = readAcpSessionConfigOptions(result);

  if (updated !== undefined) {
    applySessionConfigOptions(session, updated);
  }
}

/** Best effort: a choice the agent no longer offers keeps the agent's value. */
async function restoreSavedSessionConfig(
  session: LiveSession,
  saved: SavedAcpSessionConfig,
): Promise<void> {
  // Model first: it can change which thought levels are offered.
  const model = session.modelOptions;

  if (
    saved.modelId &&
    model &&
    model.currentModelId !== saved.modelId &&
    model.models.some(({ id }) => id === saved.modelId)
  ) {
    await setSessionConfigOption(session, model.configId, saved.modelId).catch(
      () => undefined,
    );
  }

  for (const key of ['thoughtLevel', 'mode'] as const) {
    const value = saved[key];
    const selector = session[key];

    if (
      value &&
      selector &&
      selector.currentValue !== value &&
      selector.options.some(({ id }) => id === value)
    ) {
      await setSessionConfigOption(session, selector.configId, value).catch(
        () => undefined,
      );
    }
  }
}

type StoredAcpSession = AcpBackendBinding & { id: string; nativeId: string };
const loadingSessions = new Map<string, Promise<LiveSession>>();

async function loadAcpSession(binding: StoredAcpSession): Promise<LiveSession> {
  if (
    !listAcpProfiles().some(
      ({ providerId }) => providerId === binding.providerId,
    )
  ) {
    closeAcpSession(binding.id);
    throw new Error('ACP profile is unavailable.');
  }

  const current = live.get(binding.id);

  if (current && !current.peer.isClosed) {
    return current;
  }

  const loading = loadingSessions.get(binding.id);

  if (loading) {
    return loading;
  }

  const pending = reopenAcpSession(binding).finally(() =>
    loadingSessions.delete(binding.id),
  );

  loadingSessions.set(binding.id, pending);

  return pending;
}

async function reopenAcpSession(
  binding: StoredAcpSession,
): Promise<LiveSession> {
  const { peer, canLoad } = await openPeer(binding);

  try {
    if (!canLoad) {
      throw new Error(
        'This agent cannot reopen the session. Start a new ACP chat.',
      );
    }

    const session = await openAcpSession({
      peer,
      providerId: binding.providerId,
      workspace: binding.workspace,
      nativeId: binding.nativeId,
      cwd: binding.cwd,
      mode: 'load',
    });

    // The agent forgets model, thought level, and mode across restarts, so
    // re-apply the saved choices before the session becomes visible.
    const db = getCoreAcpProfilesDb();
    const saved = db ? getSavedAcpSessionConfig({ db, id: binding.id }) : null;

    if (saved) {
      await restoreSavedSessionConfig(session, saved);
    }

    retain(binding.id, session);

    return session;
  } catch (error) {
    peer.close();
    throw error;
  }
}

export async function getAcpProfileModelOptions(
  binding: AcpBackendBinding,
): Promise<AcpModelOptions | null> {
  if (
    !listAcpProfiles().some(
      ({ providerId }) => providerId === binding.providerId,
    )
  ) {
    throw new Error('ACP profile is unavailable.');
  }

  for (const entry of live.values()) {
    if (
      !entry.peer.isClosed &&
      entry.providerId === binding.providerId &&
      entry.workspace === binding.workspace &&
      entry.modelOptions
    ) {
      rememberProfileModelOptions({
        providerId: binding.providerId,
        workspace: binding.workspace,
        modelOptions: entry.modelOptions,
      });

      return entry.modelOptions;
    }
  }

  const key = profileModelCacheKey(binding.providerId, binding.workspace);
  const cached = cachedProfileModelOptions.get(key);

  if (cached) {
    return cached;
  }

  const inflight = probingProfileModels.get(key);

  if (inflight) {
    return inflight;
  }

  const pending = (async (): Promise<AcpModelOptions | null> => {
    const { peer } = await openPeer(binding);

    try {
      const session = await openAcpSession({
        peer,
        providerId: binding.providerId,
        workspace: binding.workspace,
        nativeId: null,
        cwd: binding.cwd,
        mode: 'new',
      });

      return session.modelOptions;
    } finally {
      peer.close();
    }
  })().finally(() => {
    probingProfileModels.delete(key);
  });

  probingProfileModels.set(key, pending);

  return pending;
}

export async function getAcpSessionState(binding: StoredAcpSession): Promise<{
  modelOptions: AcpModelOptions | null;
  thoughtLevel: AcpConfigSelectOption | null;
  mode: AcpConfigSelectOption | null;
  contextUsage: AcpContextUsage | null;
}> {
  const session = await loadAcpSession(binding);

  return {
    modelOptions: session.modelOptions,
    thoughtLevel: session.thoughtLevel,
    mode: session.mode,
    contextUsage: session.contextUsage,
  };
}

export async function getAcpModelOptions(
  binding: StoredAcpSession,
): Promise<AcpModelOptions | null> {
  return (await getAcpSessionState(binding)).modelOptions;
}

type SelectAcpConfigOptionProps = {
  binding: StoredAcpSession;
  configId: string;
  value: string;
};

export async function selectAcpConfigOption({
  binding,
  configId,
  value,
}: SelectAcpConfigOptionProps): Promise<AcpConfigSelectOption> {
  if (running.has(binding.id)) {
    throw new Error(
      'Wait for the current ACP operation to finish before changing session options.',
    );
  }

  running.add(binding.id);

  try {
    const session = await loadAcpSession(binding);

    const candidates = [session.thoughtLevel, session.mode].filter(
      (entry): entry is AcpConfigSelectOption => entry !== null,
    );

    const selector = candidates.find(
      (entry) => entry.configId === configId || entry.category === configId,
    );

    if (!selector || !selector.options.some(({ id }) => id === value)) {
      throw new Error('This option value is not offered by the ACP session.');
    }

    if (selector.currentValue === value) {
      return selector;
    }

    const result = await session.peer.request('session/set_config_option', {
      sessionId: session.nativeId,
      configId: selector.configId,
      value,
    });

    const updated = readAcpSessionConfigOptions(result);

    if (updated !== undefined) {
      applySessionConfigOptions(session, updated);
    }

    const refreshed = [session.thoughtLevel, session.mode]
      .filter((entry): entry is AcpConfigSelectOption => entry !== null)
      .find((entry) => entry.configId === selector.configId);

    if (refreshed?.currentValue !== value) {
      throw new Error('The ACP agent did not select that option.');
    }

    return refreshed;
  } finally {
    running.delete(binding.id);
  }
}

export async function selectAcpModel(
  binding: StoredAcpSession,
  modelId: string,
): Promise<void> {
  if (running.has(binding.id)) {
    throw new Error(
      'Wait for the current ACP operation to finish before changing models.',
    );
  }

  running.add(binding.id);

  try {
    const session = await loadAcpSession(binding);
    const selector = session.modelOptions;

    if (!selector?.models.some(({ id }) => id === modelId)) {
      throw new Error('This model is not offered by the ACP session.');
    }

    if (selector.currentModelId === modelId) {
      return;
    }

    const result = await session.peer.request('session/set_config_option', {
      sessionId: session.nativeId,
      configId: selector.configId,
      value: modelId,
    });

    const updated = readAcpSessionConfigOptions(result);

    if (updated !== undefined) {
      applySessionConfigOptions(session, updated);
    }

    if (session.modelOptions?.currentModelId !== modelId) {
      throw new Error('The ACP agent did not select that model.');
    }
  } finally {
    running.delete(binding.id);
  }
}

const SessionUpdate = z.object({
  sessionId: z.string(),
  update: z.object({
    sessionUpdate: z.string(),
    content: z.unknown().optional(),
    toolCallId: z.string().min(1).max(500).optional(),
    title: z.string().optional(),
    kind: z.string().optional(),
    status: z.string().optional(),
    rawInput: z.record(z.string(), z.unknown()).optional().catch(undefined),
    rawOutput: z.unknown().optional(),
  }),
});

const ToolTextBlock = z.object({
  type: z.literal('content'),
  content: z.object({ type: z.literal('text'), text: z.string() }),
});

function formatAcpToolOutput(
  content: unknown,
  rawOutput: unknown,
): string | null {
  const text = Array.isArray(content)
    ? content
        .flatMap((block) => {
          const parsed = ToolTextBlock.safeParse(block);

          return parsed.success && parsed.data.content.text.trim()
            ? [parsed.data.content.text]
            : [];
        })
        .join('\n\n')
    : '';

  const output =
    text ||
    (typeof rawOutput === 'string'
      ? rawOutput
      : rawOutput == null ||
          (typeof rawOutput === 'object' &&
            !Array.isArray(rawOutput) &&
            Object.keys(rawOutput).length === 0)
        ? ''
        : (JSON.stringify(rawOutput, null, 2) ?? ''));

  const limit = 32_768;

  if (!output.trim()) {
    return null;
  }

  return output.length > limit
    ? `${output.slice(0, limit)}\n… (output truncated)`
    : output;
}

function mapUpdate(session: LiveSession, params: unknown): AgentStreamChunk[] {
  const parsed = SessionUpdate.safeParse(params);

  if (!parsed.success || parsed.data.sessionId !== session.nativeId) {
    return [];
  }

  const update = parsed.data.update;

  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    const content = z
      .object({ type: z.literal('text'), text: z.string() })
      .safeParse(update.content);

    return content.success
      ? [
          {
            kind:
              update.sessionUpdate === 'agent_message_chunk'
                ? 'text_delta'
                : 'reasoning_delta',
            text: content.data.text,
          },
        ]
      : [];
  }

  const id = update.toolCallId;

  if (
    !id ||
    !['tool_call', 'tool_call_update'].includes(update.sessionUpdate)
  ) {
    return [];
  }

  const previous = session.tools.get(id);

  if (!previous && session.tools.size >= 256) {
    session.peer.close('ACP tool event limit exceeded.');

    return [];
  }

  const status =
    update.status === 'in_progress'
      ? 'running'
      : update.status === 'completed'
        ? 'completed'
        : update.status === 'failed'
          ? 'error'
          : (previous?.status ?? 'pending');

  const extractedDiffs = extractAcpToolDiffs(update.content, session.cwd);
  const files = new Map(previous?.files?.map((file) => [file.file, file]));

  for (const diff of extractedDiffs) {
    files.set(diff.file, diff);
  }

  const tool: AgentToolCall = {
    id,
    callId: id,
    tool: update.kind ?? previous?.tool ?? 'tool',
    status,
    input: update.rawInput ?? previous?.input ?? {},
    title: update.title ?? previous?.title ?? null,
    raw: null,
    output:
      formatAcpToolOutput(update.content, update.rawOutput) ??
      previous?.output ??
      null,
    error: status === 'error' ? 'ACP tool failed.' : null,
    ...(files.size > 0 ? { files: [...files.values()] } : {}),
  };

  session.tools.set(id, tool);

  const chunks: AgentStreamChunk[] = [{ kind: 'tool', tool }];

  if (extractedDiffs.length > 0) {
    for (const diff of extractedDiffs) {
      session.diffs.set(diff.file, diff);
    }

    chunks.push({ kind: 'diff', files: [...session.diffs.values()] });
  }

  return chunks;
}

type RunAcpTurnProps = {
  binding: StoredAcpSession;
  content: string;
  context: AgentRunContext | null;
  signal: AbortSignal | null;
  onChunk: ((chunk: AgentStreamChunk) => void) | null;
  onContextUsage: ((usage: AcpContextUsage) => void) | null;
};

export async function runAcpTurn({
  binding,
  content,
  context,
  signal,
  onChunk,
  onContextUsage,
}: RunAcpTurnProps): Promise<AgentRunResult> {
  const sessionId = binding.id;

  const failure = (output: string): AgentRunResult => ({
    type: 'error',
    output,
    sessionId,
  });

  if (running.has(sessionId)) {
    return failure('This ACP session already has an active turn.');
  }

  running.add(sessionId);
  const outputs: OutputSegment[] = [];
  let session: LiveSession | null = null;
  let cancelTimer: ReturnType<typeof setTimeout> | null = null;
  let announcedStart = false;

  const cancel = () => {
    cancelAcpPermissionsForSession(sessionId);
    cancelAcpQuestionsForSession(sessionId);
    session?.peer.notify('session/cancel', { sessionId: binding.nativeId });
    cancelTimer = setTimeout(() => closeAcpSession(sessionId), 3_000);
  };

  try {
    if (signal?.aborted) {
      return failure('Request cancelled.');
    }

    announcedStart = true;
    onChunk?.({ kind: 'status', phase: 'started', message: null });
    session = await loadAcpSession(binding);

    if (signal?.aborted) {
      return failure('Request cancelled.');
    }

    const active = session;
    let textLength = 0;
    let receivedUsageUpdate = false;

    active.tools.clear();
    active.onQuestionChunk = onChunk;

    active.onContextUsage = (usage) => {
      receivedUsageUpdate = true;
      onContextUsage?.(usage);
    };

    active.onTurnUpdate = (params) => {
      if (signal?.aborted) {
        return;
      }

      const chunks = mapUpdate(active, params);

      for (const chunk of chunks) {
        if (chunk.kind === 'text_delta' || chunk.kind === 'reasoning_delta') {
          textLength += chunk.text.length;

          if (textLength > 8 * 1024 * 1024) {
            active.peer.close('ACP output limit exceeded.');

            return;
          }

          outputs.push({
            type: chunk.kind === 'text_delta' ? 'text' : 'reasoning',
            value: chunk.text,
          });
        }

        onChunk?.(chunk);
      }
    };

    signal?.addEventListener('abort', cancel, { once: true });

    const runContent = buildAgentRuntimeContent({ context, content });

    const result = z
      .object({
        stopReason: z.string(),
        usage: PromptUsage.nullish(),
      })
      .parse(
        await active.peer.request('session/prompt', {
          sessionId: binding.nativeId,
          prompt: [{ type: 'text', text: runContent }],
        }),
      );

    if (!receivedUsageUpdate && result.usage) {
      const fallbackUsed =
        result.usage.totalTokens ??
        (result.usage.inputTokens !== undefined
          ? result.usage.inputTokens + (result.usage.cachedReadTokens ?? 0)
          : null);

      if (fallbackUsed !== null) {
        const nextUsage = toAcpContextUsage({
          used: fallbackUsed,
          size: active.contextUsage?.contextLimit ?? null,
        });

        active.contextUsage = nextUsage;
        onContextUsage?.(nextUsage);
      }
    }

    if (signal?.aborted || result.stopReason === 'cancelled') {
      return failure('Request cancelled.');
    }

    return { type: 'success', sessionId, outputs };
  } catch (error) {
    return failure(
      signal?.aborted
        ? 'Request cancelled.'
        : error instanceof z.ZodError
          ? 'ACP agent returned an invalid response.'
          : error instanceof Error
            ? error.message
            : 'ACP turn failed.',
    );
  } finally {
    cancelAcpPermissionsForSession(sessionId);
    cancelAcpQuestionsForSession(sessionId);

    if (session) {
      session.onTurnUpdate = null;
      session.onQuestionChunk = null;
      session.onContextUsage = null;
    }

    if (cancelTimer !== null) {
      clearTimeout(cancelTimer);
    }

    signal?.removeEventListener('abort', cancel);
    running.delete(sessionId);

    if (announcedStart) {
      onChunk?.({ kind: 'status', phase: 'completed', message: null });
    }
  }
}
