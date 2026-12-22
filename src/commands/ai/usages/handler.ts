import type { z } from 'zod';

import { getAcpSessionState, listAcpProfiles } from '@src/backends/acp';
import {
  getCoreAcpProfilesDb,
  parseCoreAcpProviderId,
  resolveCoreAcpLaunch,
} from '@src/backends/acp-profiles';
import { getAcpSession } from '@src/backends/acp-sessions';
import {
  getOpenCodeAuthJsonPath,
  readOpenCodeAuthJson,
} from '@src/backends/opencode-sdk';
import { createModelSourceCoordinator } from '@src/core/model-source';
import {
  CORE_MODEL_SOURCE_PROVIDER_ID,
  getAgentBackend,
  getWorkspaceTarget,
} from '@src/db';
import type { WebHandlerResult } from '@src/web/ui-schema';

import { handleError, type RouteCommandContext } from '../../dispatch';

import { buildAgyUsageWindows, fetchAgyUsage } from './agy-usage';
import { renderAiUsagesCli } from './renderers/cli';
import { renderAiUsagesWeb } from './renderers/web';
import {
  ChatgptUsagePayloadSchema,
  type AiUsageWindow,
  type AiUsagesBackend,
  type AiUsagesRepresentation,
  type ChatgptRateLimitSchema,
  type ChatgptUsagePayload,
} from './representation';

const CHATGPT_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const USAGE_REQUEST_TIMEOUT_MS = 15_000;

type OpenCodeOAuthEntry = {
  type: string | null;
  access: string | null;
  accountId: string | null;
  expires: number | null;
};

type BuildUnavailableProps = {
  backend: AiUsagesBackend;
  modelSourceId: string;
  modelSourceTitle: string;
  modelId: string | null;
  provider: string | null;
  reason: string;
  hint: string | null;
};

type FormatWindowLabelProps = {
  prefix: string | null;
  limitWindowSeconds: number;
  fallbackSuffix: string;
};

type CollectRateLimitWindowsProps = {
  idPrefix: string;
  labelPrefix: string | null;
  rateLimit: z.infer<typeof ChatgptRateLimitSchema> | null | undefined;
};

type FetchOpenCodeProviderUsageProps = {
  backend: AiUsagesBackend;
  modelSourceId: string;
  modelSourceTitle: string;
  modelId: string;
  provider: string;
};

function buildUnavailable({
  backend,
  modelSourceId,
  modelSourceTitle,
  modelId,
  provider,
  reason,
  hint,
}: BuildUnavailableProps): AiUsagesRepresentation {
  return {
    kind: 'ai.usages',
    version: 1,
    meta: { command: 'ai', subcommand: 'usages' },
    data: {
      view: 'unavailable',
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason,
      hint,
    },
  };
}

function splitModelProvider(modelId: string | null): string | null {
  if (!modelId) {
    return null;
  }

  const trimmed = modelId.trim();
  const slashIndex = trimmed.indexOf('/');

  if (slashIndex <= 0) {
    return null;
  }

  return trimmed.slice(0, slashIndex).toLowerCase();
}

function readOpenCodeProviderEntry(
  provider: string,
): OpenCodeOAuthEntry | null {
  const auth = readOpenCodeAuthJson();
  const raw = auth[provider];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const record = raw as Record<string, unknown>;

  return {
    type: typeof record.type === 'string' ? record.type : null,
    access:
      typeof record.access === 'string' && record.access.trim().length > 0
        ? record.access.trim()
        : null,
    accountId:
      typeof record.accountId === 'string' && record.accountId.trim().length > 0
        ? record.accountId.trim()
        : null,
    expires:
      typeof record.expires === 'number' && Number.isFinite(record.expires)
        ? record.expires
        : null,
  };
}

function formatWindowDuration(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  if (seconds === 604_800) {
    return 'Weekly';
  }

  if (seconds === 86_400) {
    return 'Daily';
  }

  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;

    return `${days}-day`;
  }

  if (seconds % 3_600 === 0) {
    const hours = seconds / 3_600;

    return `${hours}-hour`;
  }

  if (seconds % 60 === 0) {
    const minutes = seconds / 60;

    return `${minutes}-min`;
  }

  return `${seconds}s`;
}

function formatWindowLabel({
  prefix,
  limitWindowSeconds,
  fallbackSuffix,
}: FormatWindowLabelProps): string {
  const duration = formatWindowDuration(limitWindowSeconds);
  const base = duration ? `${duration} limit` : fallbackSuffix;

  return prefix ? `${prefix} · ${base}` : base;
}

function collectRateLimitWindows({
  idPrefix,
  labelPrefix,
  rateLimit,
}: CollectRateLimitWindowsProps): AiUsageWindow[] {
  if (!rateLimit) {
    return [];
  }

  const out: AiUsageWindow[] = [];

  if (rateLimit.primary_window) {
    const w = rateLimit.primary_window;

    out.push({
      id: `${idPrefix}-primary`,
      label: formatWindowLabel({
        prefix: labelPrefix,
        limitWindowSeconds: w.limit_window_seconds,
        fallbackSuffix: 'Primary limit',
      }),
      usedPercent: Math.max(0, Math.min(100, w.used_percent)),
      limitWindowSeconds: w.limit_window_seconds,
      resetAfterSeconds: w.reset_after_seconds,
      resetAtEpochSeconds: Math.trunc(w.reset_at),
      allowed: rateLimit.allowed,
      limitReached: rateLimit.limit_reached,
    });
  }

  if (rateLimit.secondary_window) {
    const w = rateLimit.secondary_window;

    out.push({
      id: `${idPrefix}-secondary`,
      label: formatWindowLabel({
        prefix: labelPrefix,
        limitWindowSeconds: w.limit_window_seconds,
        fallbackSuffix: 'Secondary limit',
      }),
      usedPercent: Math.max(0, Math.min(100, w.used_percent)),
      limitWindowSeconds: w.limit_window_seconds,
      resetAfterSeconds: w.reset_after_seconds,
      resetAtEpochSeconds: Math.trunc(w.reset_at),
      allowed: rateLimit.allowed,
      limitReached: rateLimit.limit_reached,
    });
  }

  return out;
}

function normalizeChatgptUsageWindows(
  payload: ChatgptUsagePayload,
): AiUsageWindow[] {
  const windows: AiUsageWindow[] = [
    ...collectRateLimitWindows({
      idPrefix: 'core',
      labelPrefix: null,
      rateLimit: payload.rate_limit,
    }),
    ...collectRateLimitWindows({
      idPrefix: 'code-review',
      labelPrefix: 'Code review',
      rateLimit: payload.code_review_rate_limit,
    }),
  ];

  if (Array.isArray(payload.additional_rate_limits)) {
    payload.additional_rate_limits.forEach((entry, index) => {
      const prefix =
        entry.limit_name?.trim() ||
        entry.metered_feature?.trim() ||
        `Extra ${index + 1}`;

      windows.push(
        ...collectRateLimitWindows({
          idPrefix: `extra-${index}`,
          labelPrefix: prefix,
          rateLimit: entry.rate_limit,
        }),
      );
    });
  }

  return windows;
}

async function fetchChatgptUsage({
  backend,
  modelSourceId,
  modelSourceTitle,
  modelId,
  provider,
}: FetchOpenCodeProviderUsageProps): Promise<AiUsagesRepresentation> {
  const authPath = getOpenCodeAuthJsonPath();
  const entry = readOpenCodeProviderEntry(provider);

  if (!entry) {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `No "${provider}" credentials found in ${authPath}.`,
      hint: 'Sign in with OpenAI in OpenCode (opencode auth login) and retry.',
    });
  }

  if (entry.type === 'api') {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `The "${provider}" entry in ${authPath} is an API key.`,
      hint: 'ChatGPT subscription usage is only available for OAuth sessions.',
    });
  }

  if (!entry.access) {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `Missing OAuth access token for "${provider}" in ${authPath}.`,
      hint: 'Re-authenticate OpenAI in OpenCode (opencode auth login) and retry.',
    });
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${entry.access}`,
    Accept: 'application/json',
    'User-Agent': 'appweaver',
  };

  if (entry.accountId) {
    headers['Chatgpt-Account-Id'] = entry.accountId;
  }

  let response: Response;

  try {
    response = await fetch(CHATGPT_USAGE_URL, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(USAGE_REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `Failed to reach ChatGPT usage endpoint: ${message}`,
      hint: 'Check network connectivity and retry.',
    });
  }

  if (!response.ok) {
    const expired = entry.expires !== null && Date.now() >= entry.expires;

    if (response.status === 401 || response.status === 403) {
      return buildUnavailable({
        backend,
        modelSourceId,
        modelSourceTitle,
        modelId,
        provider,
        reason: `ChatGPT rejected the stored access token (HTTP ${response.status}).`,
        hint: expired
          ? 'The token in auth.json has expired. Re-authenticate OpenAI in OpenCode and retry.'
          : 'Re-authenticate OpenAI in OpenCode (opencode auth login) and retry.',
      });
    }

    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `ChatGPT usage endpoint returned HTTP ${response.status}.`,
      hint: null,
    });
  }

  let rawJson: unknown;

  try {
    rawJson = await response.json();
  } catch {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: 'ChatGPT usage endpoint returned invalid JSON.',
      hint: null,
    });
  }

  const parsed = ChatgptUsagePayloadSchema.safeParse(rawJson);

  if (!parsed.success) {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: 'Unexpected response shape from ChatGPT usage endpoint.',
      hint: null,
    });
  }

  const payload = parsed.data;
  const windows = normalizeChatgptUsageWindows(payload);

  const credits = payload.credits
    ? {
        hasCredits: payload.credits.has_credits,
        unlimited: payload.credits.unlimited,
        overageLimitReached: payload.credits.overage_limit_reached,
        balance: payload.credits.balance ?? null,
      }
    : null;

  return {
    kind: 'ai.usages',
    version: 1,
    meta: { command: 'ai', subcommand: 'usages' },
    data: {
      view: 'usage',
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      planType: payload.plan_type ?? null,
      allowed: payload.rate_limit?.allowed ?? true,
      limitReached: payload.rate_limit?.limit_reached ?? false,
      windows,
      credits,
      fetchedAtMs: Date.now(),
    },
  };
}

type ProviderUsageFetcher = (
  props: FetchOpenCodeProviderUsageProps,
) => Promise<AiUsagesRepresentation>;

const OPENCODE_PROVIDER_USAGE_FETCHERS: Record<string, ProviderUsageFetcher> = {
  openai: fetchChatgptUsage,
};

type BuildAcpUsagesProps = {
  ctx: RouteCommandContext;
  acp: NonNullable<ReturnType<typeof getAcpSession>>;
};

async function buildAcpUsagesRepresentation({
  ctx,
  acp,
}: BuildAcpUsagesProps): Promise<AiUsagesRepresentation> {
  const profile = listAcpProfiles().find(
    ({ providerId }) => providerId === acp.providerId,
  );

  const modelSourceTitle = profile?.source.title ?? acp.providerId;

  const state = await getAcpSessionState({ ...acp, cwd: ctx.cwd }).catch(
    () => null,
  );

  const currentModelId = state?.modelOptions?.currentModelId ?? null;

  const modelLabel =
    state?.modelOptions?.models.find(({ id }) => id === currentModelId)
      ?.label ?? currentModelId;

  const unavailable = (
    reason: string,
    hint: string | null,
  ): AiUsagesRepresentation =>
    buildUnavailable({
      backend: 'acp',
      modelSourceId: acp.providerId,
      modelSourceTitle,
      modelId: modelLabel,
      provider: null,
      reason,
      hint,
    });

  if (parseCoreAcpProviderId(acp.providerId) !== 'agy') {
    return unavailable(
      `Usage lookup is not available for ACP profile "${modelSourceTitle}".`,
      'Only the Antigravity (agy) profile reports quota limits.',
    );
  }

  const launch = resolveCoreAcpLaunch({
    db: getCoreAcpProfilesDb(),
    providerId: acp.providerId,
  });

  if (launch.status === 'unavailable') {
    return unavailable(launch.reason, null);
  }

  const usage = await fetchAgyUsage({
    executable: launch.launch.executable,
    cwd: ctx.cwd,
  });

  if (usage.status === 'failed') {
    return unavailable(usage.reason, null);
  }

  const { windows, limitReached } = buildAgyUsageWindows({
    groups: usage.groups,
    modelLabel,
    nowMs: Date.now(),
  });

  return {
    kind: 'ai.usages',
    version: 1,
    meta: { command: 'ai', subcommand: 'usages' },
    data: {
      view: 'usage',
      backend: 'acp',
      modelSourceId: acp.providerId,
      modelSourceTitle,
      modelId: modelLabel ?? 'Antigravity account',
      provider: 'antigravity',
      planType: null,
      allowed: !limitReached,
      limitReached,
      windows,
      credits: null,
      fetchedAtMs: Date.now(),
    },
  };
}

async function buildAiUsagesRepresentation(
  ctx: RouteCommandContext,
): Promise<AiUsagesRepresentation> {
  const backend = getAgentBackend(ctx.seenDb);
  const workspace = getWorkspaceTarget(ctx.seenDb);

  const acp = ctx.sessionId
    ? getAcpSession({ db: ctx.seenDb, id: ctx.sessionId, workspace })
    : null;

  if (acp) {
    return buildAcpUsagesRepresentation({ ctx, acp });
  }

  const coordinator = createModelSourceCoordinator(ctx.seenDb);

  // Mirror `ai model`/`ai models`: a web session may pin its own model, so
  // the effective model must come from that session's sticky selection, not
  // only from the workspace-global selection.
  const snapshot = ctx.sessionId
    ? await coordinator.getSnapshotForSession({
        workspaceTarget: workspace,
        backend,
        sessionId: ctx.sessionId,
      })
    : await coordinator.getSnapshot(workspace, backend);

  const modelSourceId = snapshot.providerId;
  const modelSourceTitle = snapshot.state.title;
  const modelId = snapshot.state.effectiveModelId || null;
  const provider = splitModelProvider(modelId);

  if (backend !== 'opencode') {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `Usage inspection is currently only supported for the opencode backend (active: ${backend}).`,
      hint: null,
    });
  }

  if (modelSourceId !== CORE_MODEL_SOURCE_PROVIDER_ID) {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `Active model source is "${modelSourceTitle}". Usage lookup is only supported for Core models with an openai/* model.`,
      hint: `Switch to Core models with ${ctx.prefix}ai source core if you want ChatGPT usage.`,
    });
  }

  if (!modelId || !provider) {
    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: 'No active provider/model is currently selected.',
      hint: `Select an openai/* model with ${ctx.prefix}ai model <provider/model>.`,
    });
  }

  const fetcher = OPENCODE_PROVIDER_USAGE_FETCHERS[provider];

  if (!fetcher) {
    // ChatGPT rate-limit windows belong to the signed-in OpenAI account, not
    // to whichever model this session (or the workspace default) currently
    // selects. When an OpenAI OAuth account is available, show its usage
    // even if the active model is not openai/* in this session.
    const openaiEntry = readOpenCodeProviderEntry('openai');
    const openaiFetcher = OPENCODE_PROVIDER_USAGE_FETCHERS['openai'];

    if (openaiFetcher && openaiEntry?.access && openaiEntry.type !== 'api') {
      return openaiFetcher({
        backend,
        modelSourceId,
        modelSourceTitle,
        modelId: 'openai (ChatGPT account)',
        provider: 'openai',
      });
    }

    return buildUnavailable({
      backend,
      modelSourceId,
      modelSourceTitle,
      modelId,
      provider,
      reason: `Usage inspection is currently only supported for openai/* (ChatGPT) models (active provider: "${provider}").`,
      hint: null,
    });
  }

  return fetcher({
    backend,
    modelSourceId,
    modelSourceTitle,
    modelId,
    provider,
  });
}

export async function handleAiUsages(
  ctx: RouteCommandContext,
): Promise<WebHandlerResult> {
  return handleError(async () => {
    const rep = await buildAiUsagesRepresentation(ctx);

    if (ctx.source === 'web') {
      return renderAiUsagesWeb(rep);
    }

    return renderAiUsagesCli(rep, { prefix: ctx.prefix });
  }, 'Failed to check AI usage');
}
