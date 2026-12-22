import { z, ZodError } from 'zod';

import type { AgentStreamChunk } from '@src/backends/agent-stream-chunk';
import { MonitoringSpanV1Schema } from '@src/capabilities/monitoring.v1';
import { CapabilityOperationIdSchema } from '@src/capabilities/types';
import type { PromptPayload } from '@src/core/plugin';
import type {
  WebPaymentRequest,
  WebPaymentStatus,
} from '@src/payments/web-types';
import type { TimelineHistoryItem } from '@src/timeline/types';
import type { WebCommandListItem } from '@src/web/command-catalog';
import type {
  ClientViewRoot,
  TimelineEventOutput,
  WebNodeRoot,
} from '@src/web/ui-schema';
import {
  WebArgumentFieldChoiceSchema,
  WebMonitoringActionSchema,
  WebOptionFieldHintValueSchema,
} from '@src/web/ui-schema';

import type { ComposerAiState } from './composer-ai-state';

const RequestIdSchema = z.string().min(1);

export const MonitoringTraceContextSchema = z.object({
  traceId: z.string().min(1),
  parentSpanId: z.string().min(1),
});

const CommandPayloadSchema = z.object({
  arguments: z.record(z.string(), z.unknown()).optional().default({}),
  options: z.record(z.string(), z.unknown()).optional().default({}),
});

const WebWidgetSchema = z.object({
  placement: z.enum(['header', 'fixed', 'right']),
  surface: z.enum(['modal', 'timeline_singleton']),
  label: z.string().min(1).optional(),
  modalTitle: z.string().min(1),
  icon: z.string().min(1).optional(),
  order: z.number().int().optional(),
});

/** First message when the HTTP upgrade did not include `Authorization: Nostr …` (browser WebSockets). */
export const AuthenticateClientMessageSchema = z.object({
  type: z.literal('authenticate'),
  requestId: RequestIdSchema,
  /** Full HTTP-style value, e.g. `Nostr <base64 kind-27235 event>`. */
  authorization: z.string().min(1),
});

/** Internal loopback publishers only; authorized with the bot key on `/internal/pubsub`. */
export const PublishFragmentInvalidationsClientMessageSchema = z.object({
  type: z.literal('publish_fragment_invalidations'),
  requestId: RequestIdSchema,
  keys: z.array(z.string().trim().min(1).max(256)).min(1).max(256),
});

export const RequestCommandsClientMessageSchema = z.object({
  type: z.literal('request_commands'),
  requestId: RequestIdSchema,
});

export const RequestComposerAiStateClientMessageSchema = z.object({
  type: z.literal('request_composer_ai_state'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1).nullable(),
});

export const CompactSessionClientMessageSchema = z.object({
  type: z.literal('compact_session'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1),
});

export const RenameSessionClientMessageSchema = z.object({
  type: z.literal('rename_session'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1),
  title: z.string().trim().min(1).max(120),
});

export const ForkSessionClientMessageSchema = z.object({
  type: z.literal('fork_session'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1),
  title: z.string().trim().min(1).max(120).nullable().optional(),
});

export const MarkSessionReadClientMessageSchema = z.object({
  type: z.literal('mark_session_read'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1),
  messageId: z.string().min(1).nullable(),
});

const HideSessionFromRecentsClientMessageSchema = z.object({
  type: z.literal('hide_session_from_recents'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1),
});

export const LoadTimelineClientMessageSchema = z.object({
  type: z.literal('load_timeline'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  limit: z.number().int().positive().max(200).optional().default(100),
  afterCursor: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .optional()
    .default(null),
});

export const LoadTimelineBeforeClientMessageSchema = z.object({
  type: z.literal('load_timeline_before'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  beforeCreatedAt: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(200).optional().default(100),
});

export const RunCommandClientMessageSchema = z.object({
  type: z.literal('run_command'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  command: z.string().min(1),
  subcommand: z.string().min(1),
  payload: CommandPayloadSchema.optional().default({
    arguments: {},
    options: {},
  }),
  /** When false, no timeline rows for this command session (invocation, results, prompts, prompt answers). */
  recordInTimeline: z.boolean().optional().default(true),
  restoreView: z.literal(true).optional(),
  traceContext: MonitoringTraceContextSchema.optional(),
});

export const RecordMonitoringSpansClientMessageSchema = z.object({
  type: z.literal('record_monitoring_spans'),
  requestId: RequestIdSchema,
  spans: z.array(MonitoringSpanV1Schema).min(1).max(500),
});

export const JsonCommandClientMessageSchema = z.object({
  type: z.literal('json_command'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  command: z.string().min(1),
  subcommand: z.string().min(1),
  payload: z.unknown(),
  recordInTimeline: z.boolean().optional().default(true),
});

export const RunCapabilityClientMessageSchema = z.object({
  type: z.literal('run_capability'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  operation: CapabilityOperationIdSchema,
  input: z.unknown(),
  consumerAlias: z.string().min(1),
  resultFormat: z.enum(['web', 'json']).optional().default('web'),
  providerId: z.string().min(1).optional(),
  selection: z.enum(['auto', 'always-choose']).optional().default('auto'),
  surface: z.enum(['timeline', 'modal', 'dock']).optional(),
  modalTitle: z.string().min(1).optional(),
});

export const PromptAnswerClientMessageSchema = z.object({
  type: z.literal('prompt_answer'),
  requestId: RequestIdSchema,
  submissionId: RequestIdSchema.optional(),
  answer: z.string(),
  eventId: z.string().min(1).optional(),
});

export const PaymentActionClientMessageSchema = z.object({
  type: z.literal('payment_action'),
  requestId: RequestIdSchema,
  attemptId: z.string().uuid(),
  action: z.enum([
    'reject',
    'close',
    'refresh_invoice',
    'pay_nwc',
    'webln_result',
    'check_settlement',
    'poll_settlement',
  ]),
  sourceId: z.string().min(1).optional(),
  preimage: z
    .string()
    .regex(/^[0-9a-f]{64}$/i)
    .optional(),
  error: z.string().max(500).optional(),
});

export const ChatClientMessageSchema = z.object({
  type: z.literal('chat'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  sessionId: z.string().min(1),
  content: z.string().min(1),
});

export const CancelChatClientMessageSchema = z.object({
  type: z.literal('cancel_chat'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1),
});

export const SessionQueueActionClientMessageSchema = z.object({
  type: z.literal('session_queue_action'),
  requestId: RequestIdSchema,
  sessionId: z.string().min(1),
  action: z.enum([
    'pause',
    'continue',
    'dont_pause',
    'send_now',
    'edit',
    'remove',
  ]),
  itemId: z.string().min(1).nullable(),
  content: z.string().min(1).nullable(),
});

export const SetInterventionModeClientMessageSchema = z.object({
  type: z.literal('set_intervention_mode'),
  requestId: RequestIdSchema,
  enabled: z.boolean(),
});

export const ResolveInterventionClientMessageSchema = z.object({
  type: z.literal('resolve_intervention'),
  requestId: RequestIdSchema,
  interventionId: z.string().min(1),
  action: z.enum(['continue', 'stop', 'send']),
  output: z.string().nullable(),
  remember: z.boolean(),
  ruleArgumentKey: z.string().min(1).nullable(),
  rulePattern: z.string().min(1).nullable(),
});

export const ListCapabilityProvidersClientMessageSchema = z.object({
  type: z.literal('list_capability_providers'),
  requestId: RequestIdSchema,
  capability: z.object({
    name: z.string().min(1),
    version: z.number().int().positive(),
  }),
});

export const SaveTimelineFormClientMessageSchema = z.object({
  type: z.literal('save_timeline_form'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  eventId: z.string().min(1),
  command: z.string().min(1),
  form: z.object({
    subcommand: z.object({
      name: z.string().min(1),
      summary: z.string(),
      usage: z.string(),
      aliases: z.array(z.string()),
      arguments: z.array(
        z.object({
          name: z.string().min(1),
          summary: z.string(),
          kind: z.enum(['string', 'integer', 'boolean']),
          webDefaultValue: z
            .union([z.string(), z.number(), z.boolean()])
            .optional(),
          required: z.boolean().optional(),
          variadic: z.boolean().optional(),
          multiple: z.boolean().optional(),
          webInput: z.enum(['text', 'textarea']).optional(),
          flag: z.string().optional(),
          shortFlag: z.string().nullable().optional(),
          choices: z.array(z.string()).optional(),
        }),
      ),
      options: z.array(
        z.object({
          name: z.string().min(1),
          summary: z.string(),
          kind: z.enum(['string', 'integer', 'boolean']),
          webDefaultValue: z
            .union([z.string(), z.number(), z.boolean()])
            .optional(),
          required: z.boolean().optional(),
          variadic: z.boolean().optional(),
          multiple: z.boolean().optional(),
          webInput: z.enum(['text', 'textarea']).optional(),
          flag: z.string().optional(),
          shortFlag: z.string().nullable().optional(),
          choices: z.array(z.string()).optional(),
        }),
      ),
      examples: z.array(z.string()),
      inferredWeb: z
        .object({
          executionMode: z.enum([
            'requires_input',
            'runnable_default',
            'runnable_customizable',
          ]),
        })
        .optional(),
      monitoring: WebMonitoringActionSchema.optional(),
      webWidget: WebWidgetSchema.optional(),
    }),
    values: CommandPayloadSchema,
    autoRun: z.boolean(),
    optionHints: z.record(z.string(), WebOptionFieldHintValueSchema).optional(),
    argumentChoices: z
      .record(z.string(), z.array(WebArgumentFieldChoiceSchema))
      .optional(),
  }),
});

export const DeleteTimelineEventClientMessageSchema = z.object({
  type: z.literal('delete_timeline_event'),
  requestId: RequestIdSchema,
  timelineId: z.string().min(1),
  eventId: z.string().min(1),
});

export const WebSocketClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('dismiss_notification'),
    requestId: z.string().min(1),
    id: z.string().uuid(),
  }),
  z.object({
    type: z.literal('subscribe_fragments'),
    requestId: RequestIdSchema,
    keys: z.array(z.string().trim().min(1).max(256)).max(4096),
  }),
  AuthenticateClientMessageSchema,
  PublishFragmentInvalidationsClientMessageSchema,
  RequestCommandsClientMessageSchema,
  RequestComposerAiStateClientMessageSchema,
  CompactSessionClientMessageSchema,
  RenameSessionClientMessageSchema,
  ForkSessionClientMessageSchema,
  HideSessionFromRecentsClientMessageSchema,
  MarkSessionReadClientMessageSchema,
  LoadTimelineClientMessageSchema,
  LoadTimelineBeforeClientMessageSchema,
  RunCommandClientMessageSchema,
  RecordMonitoringSpansClientMessageSchema,
  JsonCommandClientMessageSchema,
  RunCapabilityClientMessageSchema,
  PromptAnswerClientMessageSchema,
  PaymentActionClientMessageSchema,
  ChatClientMessageSchema,
  CancelChatClientMessageSchema,
  SessionQueueActionClientMessageSchema,
  SetInterventionModeClientMessageSchema,
  ResolveInterventionClientMessageSchema,
  SaveTimelineFormClientMessageSchema,
  DeleteTimelineEventClientMessageSchema,
  ListCapabilityProvidersClientMessageSchema,
]);

function summarizeWebSocketPayloadTypeField(payload: unknown): string {
  if (payload === null || payload === undefined) {
    return 'payload is null or undefined';
  }

  if (typeof payload !== 'object' || Array.isArray(payload)) {
    return `payload is ${typeof payload}`;
  }

  if (!('type' in payload)) {
    return 'no "type" field';
  }

  const raw = (payload as { type: unknown }).type;

  if (raw === undefined) {
    return '"type" is undefined';
  }

  if (typeof raw !== 'string') {
    return `"type" is ${typeof raw}`;
  }

  if (raw.length === 0) {
    return '"type" is empty string';
  }

  return JSON.stringify(raw);
}

type FormatWebSocketClientParseFailureProps = {
  payload: unknown;
  error: unknown;
};

/**
 * Zod v4 sets `ZodError.message` to JSON.stringify(issues), which is noisy in the web UI.
 * Map common failures to short copy; keep a compact hint for other schema errors.
 */
export function formatWebSocketClientParseFailure({
  payload,
  error,
}: FormatWebSocketClientParseFailureProps): string {
  const typeDesc = summarizeWebSocketPayloadTypeField(payload);

  if (error instanceof ZodError) {
    const issue0 = error.issues[0];

    if (
      issue0 &&
      issue0.code === 'invalid_union' &&
      'note' in issue0 &&
      issue0.note === 'No matching discriminator'
    ) {
      return `Unknown WebSocket message type (${typeDesc}). If you updated the web UI, restart AppWeaver so the server matches the client.`;
    }

    const detail = error.issues
      .map((issue) => {
        const path = issue.path.map(String).join('.');

        return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
      })
      .filter((m) => m.length > 0)
      .join('; ');

    return detail.length > 0
      ? `Invalid WebSocket message (${typeDesc}): ${detail}`
      : `Invalid WebSocket message (${typeDesc}).`;
  }

  return error instanceof Error ? error.message : String(error);
}

export type AuthenticateClientMessage = z.infer<
  typeof AuthenticateClientMessageSchema
>;
export type RequestCommandsClientMessage = z.infer<
  typeof RequestCommandsClientMessageSchema
>;
export type RequestComposerAiStateClientMessage = z.infer<
  typeof RequestComposerAiStateClientMessageSchema
>;
export type RunCommandClientMessage = z.infer<
  typeof RunCommandClientMessageSchema
>;
export type RecordMonitoringSpansClientMessage = z.infer<
  typeof RecordMonitoringSpansClientMessageSchema
>;
export type JsonCommandClientMessage = z.infer<
  typeof JsonCommandClientMessageSchema
>;
export type RunCapabilityClientMessage = z.infer<
  typeof RunCapabilityClientMessageSchema
>;
export type LoadTimelineClientMessage = z.infer<
  typeof LoadTimelineClientMessageSchema
>;
export type LoadTimelineBeforeClientMessage = z.infer<
  typeof LoadTimelineBeforeClientMessageSchema
>;
export type PromptAnswerClientMessage = z.infer<
  typeof PromptAnswerClientMessageSchema
>;
export type PaymentActionClientMessage = z.infer<
  typeof PaymentActionClientMessageSchema
>;
export type ChatClientMessage = z.infer<typeof ChatClientMessageSchema>;
export type ResolveInterventionClientMessage = z.infer<
  typeof ResolveInterventionClientMessageSchema
>;
export type SaveTimelineFormClientMessage = z.infer<
  typeof SaveTimelineFormClientMessageSchema
>;
export type DeleteTimelineEventClientMessage = z.infer<
  typeof DeleteTimelineEventClientMessageSchema
>;
export type ListCapabilityProvidersClientMessage = z.infer<
  typeof ListCapabilityProvidersClientMessageSchema
>;
export type WebSocketClientMessage = z.infer<
  typeof WebSocketClientMessageSchema
>;

export type CommandsResultServerMessage = {
  type: 'commands_result';
  requestId: string;
  commands: WebCommandListItem[];
  pluginLoadFailures: import('@src/core/plugin-loading').PluginLoadFailure[];
};

export type ComposerAiStateResultServerMessage = {
  type: 'composer_ai_state_result';
  requestId: string;
  state: ComposerAiState;
};

export type ComposerAiStateUpdatedServerMessage = {
  type: 'composer_ai_state_updated';
  requestId: string;
  sessionId: string;
  state: ComposerAiState;
};

export type SessionTitleUpdatedServerMessage = {
  type: 'session_title_updated';
  requestId: string;
  sessionId: string;
  workspace: ComposerAiState['workspace'];
  title: string | null;
};

export type ProcessRestartServerMessage = {
  type: 'process_restart';
  requestId: string;
  view: ClientViewRoot;
};

export type TimelineEventsResultServerMessage = {
  type: 'timeline_events_result';
  requestId: string;
  timelineId: string;
  items: TimelineHistoryItem[];
  hasMore: boolean;
  firstUnreadId: string | null;
  cursor?: number;
};

export type CommandResultServerMessage = {
  type: 'command_result';
  requestId: string;
  output: string | WebNodeRoot | ClientViewRoot | TimelineEventOutput;
  timelineEventId?: string;
};

export type PromptServerMessage = {
  type: 'prompt';
  promptRequestId?: string;
  requestId: string;
  prompt: PromptPayload;
  timelineEventId?: string;
};

export type ChatResultServerMessage = {
  type: 'chat_result';
  requestId: string;
  sessionId: string;
  eventId: string | null;
  cancelled?: boolean;
  output: string;
};

export type ChatStreamChunkServerMessage = {
  type: 'chat_stream_chunk';
  requestId: string;
  sessionId: string;
  chunk: AgentStreamChunk;
};

export type InterventionRequestServerMessage = {
  type: 'intervention_request';
  requestId: string;
  intervention: {
    id: string;
    phase: 'before' | 'after';
    sessionId: string;
    callId: string;
    tool: string;
    args: Record<string, unknown>;
    output: string | null;
    matchedRuleId?: string;
    matchedRulePattern?: string | null;
  };
};

export type CapabilityProvidersResultServerMessage = {
  type: 'capability_providers_result';
  requestId: string;
  capability: { name: string; version: number };
  providers: import('@src/capabilities/types').CapabilityProviderSummary[];
};

export type CapabilityResultServerMessage = {
  type: 'capability_result';
  requestId: string;
  operation: import('@src/capabilities/types').CapabilityOperationId;
  output: unknown;
  provider: import('@src/capabilities/types').CapabilityProviderSummary;
};

export type DoneServerMessage = {
  type: 'done';
  requestId: string;
  instanceId?: string;
  nextSessionId?: string;
  forkedSessionId?: string;
  parentSessionId?: string;
  forkedSessionTitle?: string | null;
};

export type ErrorServerMessage = {
  type: 'error';
  requestId: string;
  message: string;
};

export type PaymentRequestServerMessage = {
  type: 'payment_request';
  requestId: string;
  payment: WebPaymentRequest;
};

export type PaymentStatusServerMessage = {
  type: 'payment_status';
  requestId: string;
  status: WebPaymentStatus;
};

export type SessionRunStateServerMessage = {
  type: 'session_run_state';
  requestId: string;
  sessionId: string;
  view: import('./session-runs').SessionRunView;
};

export type ChatStartedServerMessage = {
  type: 'chat_started';
  requestId: string;
  sessionId: string;
  content: string;
};

export type FragmentInvalidatedServerMessage = {
  type: 'fragment_invalidated';
  requestId: string;
  key: string;
};

export type NotificationInboxServerMessage = {
  type: 'notification_inbox';
  requestId: string;
  inbox: import('./notification-types').NotificationInbox;
};

export type WebSocketServerMessage =
  | NotificationInboxServerMessage
  | FragmentInvalidatedServerMessage
  | AgentPermissionsServerMessage
  | SessionRunStateServerMessage
  | ChatStartedServerMessage
  | CommandsResultServerMessage
  | ProcessRestartServerMessage
  | SessionTitleUpdatedServerMessage
  | ComposerAiStateUpdatedServerMessage
  | ComposerAiStateResultServerMessage
  | TimelineEventsResultServerMessage
  | CommandResultServerMessage
  | PromptServerMessage
  | ChatStreamChunkServerMessage
  | InterventionRequestServerMessage
  | ChatResultServerMessage
  | CapabilityProvidersResultServerMessage
  | CapabilityResultServerMessage
  | PaymentRequestServerMessage
  | PaymentStatusServerMessage
  | DoneServerMessage
  | ErrorServerMessage;

export type AgentPermissionsServerMessage = {
  type: 'agent_permissions';
  requestId: string;
  sessionId: string;
  permissions: import('../backends/opencode-permissions').OpenCodePermissionPrompt[];
};

export function createCapabilityProvidersResultMessage(params: {
  requestId: string;
  capability: { name: string; version: number };
  providers: import('@src/capabilities/types').CapabilityProviderSummary[];
}): CapabilityProvidersResultServerMessage {
  return {
    type: 'capability_providers_result',
    requestId: params.requestId,
    capability: params.capability,
    providers: params.providers,
  };
}

export function createCapabilityResultMessage(params: {
  requestId: string;
  operation: import('@src/capabilities/types').CapabilityOperationId;
  output: unknown;
  provider: import('@src/capabilities/types').CapabilityProviderSummary;
}): CapabilityResultServerMessage {
  return {
    type: 'capability_result',
    requestId: params.requestId,
    operation: params.operation,
    output: params.output,
    provider: params.provider,
  };
}

type CreateCommandsResultMessageProps = {
  requestId: string;
  commands: WebCommandListItem[];
  pluginLoadFailures: import('@src/core/plugin-loading').PluginLoadFailure[];
};

export function createCommandsResultMessage(
  params: CreateCommandsResultMessageProps,
): CommandsResultServerMessage {
  return {
    type: 'commands_result',
    requestId: params.requestId,
    commands: params.commands,
    pluginLoadFailures: params.pluginLoadFailures,
  };
}

export function createComposerAiStateResultMessage(params: {
  requestId: string;
  state: ComposerAiState;
}): ComposerAiStateResultServerMessage {
  return {
    type: 'composer_ai_state_result',
    requestId: params.requestId,
    state: params.state,
  };
}

export function createCommandResultMessage(params: {
  requestId: string;
  output: string | WebNodeRoot | ClientViewRoot | TimelineEventOutput;
}): CommandResultServerMessage {
  return {
    type: 'command_result',
    requestId: params.requestId,
    output: params.output,
  };
}

export function createTimelineEventsResultMessage(params: {
  requestId: string;
  timelineId: string;
  items: TimelineHistoryItem[];
  hasMore: boolean;
  firstUnreadId: string | null;
}): TimelineEventsResultServerMessage {
  return {
    type: 'timeline_events_result',
    requestId: params.requestId,
    timelineId: params.timelineId,
    items: params.items,
    hasMore: params.hasMore,
    firstUnreadId: params.firstUnreadId,
  };
}

export function createPromptMessage(params: {
  requestId: string;
  prompt: PromptPayload;
}): PromptServerMessage {
  return {
    type: 'prompt',
    requestId: params.requestId,
    prompt: params.prompt,
  };
}

export function createChatResultMessage(params: {
  requestId: string;
  sessionId: string;
  eventId: string | null;
  output: string;
  cancelled?: boolean;
}): ChatResultServerMessage {
  return {
    type: 'chat_result',
    requestId: params.requestId,
    sessionId: params.sessionId,
    eventId: params.eventId,
    output: params.output,
    ...(params.cancelled ? { cancelled: true } : {}),
  };
}

export function createChatStreamChunkMessage(params: {
  requestId: string;
  sessionId: string;
  chunk: AgentStreamChunk;
}): ChatStreamChunkServerMessage {
  return {
    type: 'chat_stream_chunk',
    requestId: params.requestId,
    sessionId: params.sessionId,
    chunk: params.chunk,
  };
}

export function createInterventionRequestMessage(params: {
  requestId: string;
  intervention: InterventionRequestServerMessage['intervention'];
}): InterventionRequestServerMessage {
  return {
    type: 'intervention_request',
    requestId: params.requestId,
    intervention: params.intervention,
  };
}

export function createDoneMessage(requestId: string): DoneServerMessage {
  return {
    type: 'done',
    requestId,
  };
}

export function createErrorMessage(params: {
  requestId: string;
  message: string;
}): ErrorServerMessage {
  return {
    type: 'error',
    requestId: params.requestId,
    message: params.message,
  };
}

export function createPaymentRequestMessage(
  payment: WebPaymentRequest,
): PaymentRequestServerMessage {
  return {
    type: 'payment_request',
    requestId: payment.attemptId,
    payment,
  };
}

export function createPaymentStatusMessage(
  status: WebPaymentStatus,
): PaymentStatusServerMessage {
  return {
    type: 'payment_status',
    requestId: status.attemptId,
    status,
  };
}
