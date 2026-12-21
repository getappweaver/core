// ---------------------------------------------------------------------------
// src/core/plugin.ts — Plugin system types

import { readFileSync } from 'fs';
import { basename, join } from 'path';

import type { EventTemplate, NostrEvent, SimplePool } from 'nostr-tools';
import { z } from 'zod';

import type { AgentStreamChunk } from '@src/backends/agent-stream-chunk';
import type {
  AgentRunResult,
  ChatCompletionMessage,
  ChatCompletionResult,
} from '@src/backends/types';
import {
  normalizeCapabilityRelations,
  PluginCapabilityRelationsSchema,
  type PluginCapabilityRelations,
} from '@src/capabilities/relations';
import type {
  CapabilityClient,
  DefinedCapabilityProvider,
} from '@src/capabilities/types';
import type { AgentBackendName, WorkspaceTarget } from '@src/db';
import { log } from '@src/logger';
import type { MessageSource } from '@src/messaging';
import type { NostrResolutionService } from '@src/nostr/resolution-service';
import type { WotServices } from '@src/nostr/wot-service';
import type { InteractivePaymentService } from '@src/payments/types';
import type { AiDefinition } from '@src/system/ai-definition';
import type { CommandDefinition } from '@src/system/command-definition';
import type { StoryDefinition } from '@src/system/story-definition';
import type { WebHandlerResult, WebNodeRoot } from '@src/web/ui-schema';

import type { Monitoring } from './monitoring';

// ---------------------------------------------------------------------------
export type SendReplyFn = (message: string) => Promise<void>;
export type PluginModelSourceOption = {
  providerId: string;
  alias: string;
  title: string;
};

export type PluginAgentDefaults = {
  backend: 'opencode';
  provider: 'local';
  modelSource: string;
  model: string | null;
  effectiveModel: string;
  workspaceTarget: WorkspaceTarget;
};

export type PluginAgentRunProps = {
  prompt: string;
  sessionId: string | null;
  workspaceTarget: WorkspaceTarget | null;
  /** Optional model-source provider ID or unique alias; null inherits workspace selection. */
  modelSourceId?: string | null;
  /** Optional model ID within the resolved source; null inherits its selection. */
  modelId?: string | null;
  cwd: string | null;
  onAgentStreamChunk: ((chunk: AgentStreamChunk) => void) | null;
  abortSignal: AbortSignal | null;
  context: PluginAgentContextOptions | null;
};

export type PluginAgentContextOptions = {
  runtimeContext: boolean;
  workspaceInstructions: boolean;
  agentsInstructions: boolean;
  extraInstructions: string | null;
};

export type PluginAgentRunResult = AgentRunResult & {
  backend: 'opencode';
  modelSourceId: string;
};

export type PluginTextCompletionProps = {
  messages: ChatCompletionMessage[];
  workspaceTarget: WorkspaceTarget | null;
  modelSourceId: string | null;
  modelId: string | null;
  abortSignal: AbortSignal | null;
};

export type PluginAgentService = {
  getDefaults(): PluginAgentDefaults;
  getEffectiveModel(props: {
    backend?: 'opencode' | 'cursor' | null;
    model?: string | null;
    workspaceTarget: WorkspaceTarget | null;
  }): string;
  getAvailableModels(props?: {
    backend?: 'opencode' | 'cursor' | null;
    modelSourceId?: string | null;
    workspaceTarget?: WorkspaceTarget | null;
  }): Promise<string[]>;
  getAvailableModelSources?(props?: {
    workspaceTarget?: WorkspaceTarget | null;
  }): Promise<PluginModelSourceOption[]>;
  run(props: PluginAgentRunProps): Promise<PluginAgentRunResult>;
  completeText(props: PluginTextCompletionProps): Promise<ChatCompletionResult>;
};
export type TextPromptPayload = {
  type: 'text-prompt';
  value: string;
};
export type WebPromptPayload = {
  type: 'web-prompt';
  value: WebNodeRoot;
};
export type PromptPayload = TextPromptPayload | WebPromptPayload;
export type PromptFn = (message: string | PromptPayload) => Promise<string>;

export type SendWebPushNotificationProps = {
  title: string;
  body: string;
  url: string;
};

export type SendWebPushNotificationResult =
  | { status: 'disabled' }
  | {
      status: 'complete';
      attempted: number;
      accepted: number;
      failed: number;
      removed: number;
    };

export type SendWebPushNotificationFn = (
  notification: SendWebPushNotificationProps,
) => Promise<SendWebPushNotificationResult>;

export type ExecutePluginToolProps = {
  alias: string;
  toolName: string;
  input: Record<string, unknown>;
  /** AppWeaver session running the caller, when the transport provides one. */
  sessionId?: string | null;
};

export type ExecutePluginToolFn = (
  props: ExecutePluginToolProps,
) => Promise<string>;

export function createTextPrompt(value: string): TextPromptPayload {
  return {
    type: 'text-prompt',
    value,
  };
}

export function createWebPrompt(value: WebNodeRoot): WebPromptPayload {
  return {
    type: 'web-prompt',
    value,
  };
}

export function getPromptPayloadValue(
  message: string | PromptPayload,
): string | WebNodeRoot {
  if (typeof message === 'string') {
    return message;
  }

  return message.value;
}

/**
 * Long-lived services scoped to one installed plugin.
 *
 * Core creates this once during plugin registration and passes it to `onInit`.
 * Plugins may retain it for background work, so it must not contain state tied
 * to a command, transport, browser connection, or interactive prompt session.
 *
 * - **getRoutstrSkKey** — Routstr API key from DB when applicable.
 * - **agent** — Core-owned agent execution with fresh sessions by default and explicit resumption.
 */
export type PluginContext = {
  pool: SimplePool;
  masterPubkey: string;
  agent: PluginAgentService;
  sendReply: SendReplyFn;
  sendDm: SendReplyFn;
  sendWebPush: SendWebPushNotificationFn;
  executePluginTool: ExecutePluginToolFn;
  wot: WotServices;
  nostrResolution: NostrResolutionService;
  /** @deprecated Use `wot.getWotScore`. Kept temporarily for older plugins. */
  getWotScore: (pubkey: string, rootPubkey?: string) => number | null;
  signWithBunker: (
    eventTemplate: EventTemplate,
    bunkerName?: string,
  ) => Promise<NostrEvent>;
  getRoutstrSkKey: () => string | null;
  /** Core-owned workspace resolution; no access to the core database is exposed. */
  workspace: {
    getActiveTarget: () => WorkspaceTarget;
    rootFor: (target: WorkspaceTarget) => string;
  };
  /** Read-only session directory for the active workspace. */
  sessions?: PluginSessionDirectory;
  modelSource: {
    getActiveProviderId: (target: WorkspaceTarget) => string;
    withDrainedRuns: <T>(work: () => Promise<T>) => Promise<T>;
  };
  /** Plugin-scoped client for invoking registered capability operations. */
  capabilities: CapabilityClient;
  /** Best-effort tracing facade. No registered provider means spans are discarded. */
  monitoring: Monitoring;
  notifications?: import('./notifications').NotificationPublisher;
};

export type PluginSessionDirectory = {
  list: () => Array<{ id: string; title: string | null }>;
  find: (id: string) => { id: string; title: string | null } | null;
  pendingQuestions?: (id: string) => {
    refreshKey: string;
    actions: NonNullable<
      import('@src/web/notification-types').InboxNotification['action']
    >[];
  };
};

export type PluginSessionBackendOption = {
  id: string;
  label: string;
  backend: AgentBackendName | 'acp';
  acpProviderId: string | null;
  supportsModelSource: boolean;
};

export type PluginSessionModelQuery = {
  backend: AgentBackendName | 'acp' | null;
  acpProviderId: string | null;
  modelSourceId: string | null;
};

type PluginSessionLaunchProps = PluginSessionModelQuery & {
  modelId: string | null;
  prompt: string;
  bindSession: (sessionId: string) => void;
};

export type PluginSessionPromptProps = {
  sessionId: string;
  prompt: string;
};

/** Available to interactive web commands. Bind succeeds before the first turn is queued. */
export type PluginSessionLauncher = {
  listBackends: () => PluginSessionBackendOption[];
  getActiveBackendId: () => string;
  listModels: (
    props: PluginSessionModelQuery,
  ) => Promise<Array<{ id: string; label: string }>>;
  launch: (props: PluginSessionLaunchProps) => Promise<string>;
  /** Queue a prompt turn in an existing session of the active workspace, keeping its model selection. */
  promptExistingSession: (props: PluginSessionPromptProps) => Promise<void>;
};

/** Core-owned context before a plugin-scoped capability client is attached. */
export type PluginHostContext = Omit<
  PluginContext,
  'capabilities' | 'monitoring' | 'notifications'
> & {
  notificationsFor?: (
    source: string,
  ) => import('./notifications').NotificationPublisher;
};

const PluginPackageJsonSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  appweaver: z.object({
    title: z.string().min(1).optional(),
    icon: z.string().min(1).optional(),
    capabilities: PluginCapabilityRelationsSchema,
    coreApiVersion: z.string().min(1),
    description: z.string().min(1),
  }),
});

/** Parsed plugin package.json: flattened shape returned by parsePluginPackageJson. */
export type PluginPackageJson = {
  name: string;
  version: string;
  coreApiVersion: string;
  description: string;
  title: string;
  icon: string | null;
  capabilities: PluginCapabilityRelations;
};

type ParsePluginPackageJsonProps = {
  /** Plugin directory (e.g. import.meta.dir); package.json is read from here. */
  pluginDir: string;
};

/**
 * Reads and validates a plugin's package.json. All of name, version, coreApiVersion, and description are required.
 * On parse failure logs errors and returns null.
 */
export function parsePluginPackageJson({
  pluginDir,
}: ParsePluginPackageJsonProps): PluginPackageJson | null {
  const alias = basename(pluginDir);
  const path = join(pluginDir, 'package.json');

  let raw: string;

  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    log.error(
      `Plugin ${alias}: failed to read package.json at ${path}: ${String(err)}`,
    );

    return null;
  }

  let data: unknown;

  try {
    data = JSON.parse(raw);
  } catch (err) {
    log.error(`Plugin ${alias}: invalid JSON in package.json: ${String(err)}`);

    return null;
  }

  const result = PluginPackageJsonSchema.safeParse(data);

  if (!result.success) {
    log.error(
      `Plugin ${alias}: invalid package.json: ${result.error.toString()}`,
    );

    return null;
  }

  const { name, version, appweaver } = result.data;

  return {
    name,
    version,
    coreApiVersion: appweaver.coreApiVersion,
    description: appweaver.description,
    title: appweaver.title ?? name,
    icon: appweaver.icon ?? null,
    capabilities: normalizeCapabilityRelations(appweaver.capabilities),
  };
}

export type PluginIdentity = {
  name: string;
  alias: string;
  version: string;
  /** Short description for help and publish; optional. */
  description?: string;
};

/**
 * Request-scoped context for one plugin command invocation.
 *
 * Core creates this during dispatch. Transport-bound functions such as
 * `promptFn` are valid only while the handler is running and must not be
 * retained for scheduled or other background work.
 */
export type PluginInvocationContext = {
  prefix: string;
  source: MessageSource;
  agent: PluginAgentService;
  /** AppWeaver session the command runs in (web timeline), when available. */
  sessionId?: string | null;
  sessionLauncher?: PluginSessionLauncher;
  sendReply?: SendReplyFn;
  /** Present only when the current transport can carry a correlated answer. */
  promptFn?: PromptFn;
  /** Core-owned, request-scoped payment broker; unsupported transports return a typed result. */
  payments: InteractivePaymentService;
  jsonPayload?: unknown;
};

export type PluginStoriesProvider =
  | StoryDefinition<unknown>[]
  | ((prefix: string, alias: string) => StoryDefinition<unknown>[]);

export type BotPlugin = {
  identity: PluginIdentity;
  onInit: (ctx: PluginContext) => void;
  onReady?: (ctx: PluginContext) => void | Promise<void>;
  /** Release long-lived timers, sockets and databases before shared host shutdown. */
  onStop?: () => void | Promise<void>;
  handler: (
    args: string[],
    context: PluginInvocationContext,
  ) => Promise<WebHandlerResult>;
  helpText: (alias: string, prefix: string) => string[];
  /** When set, global `help <alias>` can render structured CLI help via core. */
  commandDefinition:
    CommandDefinition | ((prefix: string, alias: string) => CommandDefinition);
  stories?: PluginStoriesProvider;
  aiDefinition?: AiDefinition<z.ZodType, any, any>;
  capabilityProviders?: readonly DefinedCapabilityProvider[];
};
