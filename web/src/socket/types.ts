import type { Accessor, Setter } from 'solid-js';

import type { AgentFileDiff } from '@src/backends/agent-stream-chunk';
import type {
  WebPaymentRequest,
  WebPaymentStatus,
} from '@src/payments/web-types';

import type { ChatHook } from '../chat/types';
import type { NostrAuthContextValue } from '../contexts/NostrAuthContext';
import type { CommandDetail, TimelineItem } from '../types';
import type {
  CapabilityProvidersResultServerMessage,
  CapabilityResultServerMessage,
  ChatResultServerMessage,
  ChatStreamChunkServerMessage,
  CommandResultServerMessage,
  ComposerAiStateResultServerMessage,
  CommandsResultServerMessage,
  DoneServerMessage,
  ErrorServerMessage,
  InterventionRequestServerMessage,
  PaymentRequestServerMessage,
  PaymentStatusServerMessage,
  PromptPayload,
  PromptServerMessage,
  ProcessRestartServerMessage,
  SessionTitleUpdatedServerMessage,
  ComposerAiStateUpdatedServerMessage,
  TimelineEventsResultServerMessage,
  ToolIntervention,
} from '../ws-types';

export type PendingRequest = {
  recordInTimeline?: boolean;
  suppressErrorUi?: boolean;
  onCommandsResult?: (message: CommandsResultServerMessage) => void;
  onComposerAiStateResult?: (
    message: ComposerAiStateResultServerMessage,
  ) => void;
  onTimelineEventsResult?: (message: TimelineEventsResultServerMessage) => void;
  onCapabilityProvidersResult?: (
    message: CapabilityProvidersResultServerMessage,
  ) => void;
  onCapabilityResult?: (message: CapabilityResultServerMessage) => void;
  onCommandResult?: (message: CommandResultServerMessage) => void;
  onPrompt?: (message: PromptServerMessage) => void;
  onStreamChunk?: (message: ChatStreamChunkServerMessage) => void;
  onChatResult?: (message: ChatResultServerMessage) => void;
  onDone?: (message: DoneServerMessage) => void;
  onError?: (message: ErrorServerMessage) => void;
};

export type IncomingServerMessage =
  | import('@src/web/ws-schema').NotificationInboxServerMessage
  | import('@src/web/ws-schema').AgentPermissionsServerMessage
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

export type SplitPromptPayloadResult = {
  text: string | null;
  web: import('@src/web/ui-schema').WebNodeRoot | null;
};

export type SocketAppAdapters = {
  auth: Pick<NostrAuthContextValue, 'authState' | 'getNip98Token'>;
  timelineId: Accessor<string>;
  setTimelineId: (sessionId: string) => void;
  setFirstUnreadId: (eventId: string | null) => void;
  focusUnreadDivider: (sessionId: string, onFocused: () => void) => void;
  setCommands: Setter<CommandDetail[]>;
  onNotificationInbox?: (
    inbox: import('@src/web/notification-types').NotificationInbox,
  ) => void;
  onAgentPermissions?: (
    message: import('@src/web/ws-schema').AgentPermissionsServerMessage,
  ) => void;
  setComposerAiState: Setter<
    import('../commands/types').ComposerAiState | null
  >;
  setLoadingCommands: Setter<boolean>;
  setAgentWorking: Setter<boolean>;
  setToolInterventions: Setter<Record<string, ToolIntervention>>;
  setPaymentRequest: Setter<WebPaymentRequest | null>;
  setPaymentStatus: Setter<WebPaymentStatus | null>;
  setSessionDiffFiles: Setter<AgentFileDiff[]>;
  setTimeline: Setter<TimelineItem[]>;
  prependSessionHistory: (
    update: (current: TimelineItem[]) => TimelineItem[],
  ) => void;
  appendTimelineCatchUp: (
    update: (items: TimelineItem[]) => TimelineItem[],
  ) => void;
  appendSystemMessage: (text: string) => void;
  createId: () => string;
  chat: Pick<
    ChatHook,
    | 'registerChatRequest'
    | 'clearRequest'
    | 'handleStreamDiff'
    | 'handleStreamReasoningDelta'
    | 'handleStreamSummary'
    | 'handleStreamTextDelta'
    | 'handleStreamTool'
  >;
  onSocketTeardown: () => void;
};

export type SocketState = {
  socket: import('./companion').CommandSocket | null;
  wsReconnectTimer: number | null;
  pendingRequests: Map<string, PendingRequest>;
};

export type SocketConnectHandlers = {
  setWsConnected: (value: boolean) => void;
  clearWebPendingState: () => void;
};

export type SocketOpenHandlers = {
  clearSocketReconnectTimer: () => void;
  sendSocketMessage: (message: unknown) => void;
};

export type SocketCloseHandlers = SocketConnectHandlers & {
  scheduleSocketReconnect: () => void;
};

export type SocketMessageHandlers = {
  handleServerMessage: (message: IncomingServerMessage) => void;
};

export type SocketAuthBootstrapHandlers = {
  setWsConnected: (value: boolean) => void;
  clearSocketReconnectTimer: () => void;
  sendSocketMessage: (message: unknown) => void;
};

export type PromptPayloadLike = PromptPayload;
