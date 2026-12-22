import type { AgentStreamChunk } from '@src/backends/agent-stream-chunk';
import type { CapabilityProviderSummary } from '@src/capabilities/types';
import type {
  WebPaymentRequest,
  WebPaymentStatus,
} from '@src/payments/web-types';
import type { TimelineHistoryItem } from '@src/timeline/types';
import type {
  ClientViewRoot,
  TimelineEventOutput,
  WebNodeRoot,
} from '@src/web/ui-schema';

import type { ComposerAiState } from './commands/types';
import type { CommandDetail } from './types';

export type PromptPayload =
  | {
      type: 'text-prompt';
      value: string;
    }
  | {
      type: 'web-prompt';
      value: WebNodeRoot;
    };

export type CommandsResultServerMessage = {
  type: 'commands_result';
  requestId: string;
  commands: CommandDetail[];
  pluginLoadFailures?: import('@src/core/plugin-loading').PluginLoadFailure[];
};

export type ComposerAiStateResultServerMessage = {
  type: 'composer_ai_state_result';
  requestId: string;
  state: ComposerAiState;
};

export type ComposerAiStateUpdatedServerMessage =
  import('@src/web/ws-schema').ComposerAiStateUpdatedServerMessage;

export type SessionTitleUpdatedServerMessage =
  import('@src/web/ws-schema').SessionTitleUpdatedServerMessage;

export type ProcessRestartServerMessage =
  import('@src/web/ws-schema').ProcessRestartServerMessage;

export type CommandResultServerMessage = {
  type: 'command_result';
  requestId: string;
  output: string | WebNodeRoot | ClientViewRoot | TimelineEventOutput;
  timelineEventId?: string;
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

export type CapabilityProvidersResultServerMessage = {
  type: 'capability_providers_result';
  requestId: string;
  capability: { name: string; version: number };
  providers: CapabilityProviderSummary[];
};

export type CapabilityResultServerMessage = {
  type: 'capability_result';
  requestId: string;
  operation: import('@src/capabilities/types').CapabilityOperationId;
  output: unknown;
  provider: CapabilityProviderSummary;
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

export type ToolIntervention = {
  id: string;
  phase: 'before' | 'after';
  sessionId: string;
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  output: string | null;
  submitted?: boolean;
  matchedRuleId?: string;
  matchedRulePattern?: string | null;
};

export type InterventionRequestServerMessage = {
  type: 'intervention_request';
  requestId: string;
  intervention: ToolIntervention;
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

export type WebSocketServerMessage =
  | import('@src/web/ws-schema').SessionRunStateServerMessage
  | import('@src/web/ws-schema').FragmentInvalidatedServerMessage
  | import('@src/web/ws-schema').ChatStartedServerMessage
  | CommandsResultServerMessage
  | ProcessRestartServerMessage
  | SessionTitleUpdatedServerMessage
  | ComposerAiStateUpdatedServerMessage
  | ComposerAiStateResultServerMessage
  | TimelineEventsResultServerMessage
  | CapabilityProvidersResultServerMessage
  | CapabilityResultServerMessage
  | CommandResultServerMessage
  | PromptServerMessage
  | ChatStreamChunkServerMessage
  | InterventionRequestServerMessage
  | PaymentRequestServerMessage
  | PaymentStatusServerMessage
  | ChatResultServerMessage
  | DoneServerMessage
  | ErrorServerMessage;
