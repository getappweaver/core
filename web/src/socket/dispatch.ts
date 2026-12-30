import type { WebNodeRoot } from '@src/web/ui-schema';

import { logChatDebug } from '../chat/debug';
import { queueWebFragmentRefresh } from '../components/web-node/fragment-refresh';
import type { CommandOutput } from '../types';

import { showProcessRestartNotice } from './process-restart';
import type {
  IncomingServerMessage,
  PendingRequest,
  PromptPayloadLike,
  SocketAppAdapters,
  SplitPromptPayloadResult,
} from './types';

export function splitPromptPayload(
  prompt: PromptPayloadLike,
): SplitPromptPayloadResult {
  if (prompt.type === 'text-prompt') {
    return {
      text: prompt.value,
      web: null,
    };
  }

  return {
    text: null,
    web: prompt.value,
  };
}

export function splitCommandOutput(output: CommandOutput | undefined): {
  text: string | null;
  web: Extract<CommandOutput, { kind: 'ui' }> | null;
  clientView: Extract<CommandOutput, { kind: 'client_view' }> | null;
  timelineEvent: Extract<CommandOutput, { kind: 'timeline_event' }> | null;
} {
  if (typeof output === 'string') {
    return {
      text: output,
      web: null,
      clientView: null,
      timelineEvent: null,
    };
  }

  if (output?.kind === 'ui') {
    return {
      text: null,
      web: output,
      clientView: null,
      timelineEvent: null,
    };
  }

  if (output?.kind === 'client_view') {
    return {
      text: null,
      web: null,
      clientView: output,
      timelineEvent: null,
    };
  }

  if (output?.kind === 'timeline_event') {
    return {
      text: null,
      web: null,
      clientView: null,
      timelineEvent: output,
    };
  }

  return {
    text: '(no output)',
    web: null,
    clientView: null,
    timelineEvent: null,
  };
}

export function replaceCommandResultWeb(
  setTimeline: SocketAppAdapters['setTimeline'],
  itemId: string,
  web: WebNodeRoot,
): void {
  setTimeline((prev) =>
    prev.map((entry) =>
      entry.id === itemId && entry.type === 'command_result'
        ? { ...entry, web, text: null }
        : entry,
    ),
  );
}

export function appendSystemMessageToTimeline(
  setTimeline: SocketAppAdapters['setTimeline'],
  createId: SocketAppAdapters['createId'],
  text: string,
): void {
  setTimeline((prev) => [...prev, { id: createId(), type: 'system', text }]);
}

export function handleServerMessage(params: {
  message: IncomingServerMessage;
  pendingRequests: Map<string, PendingRequest>;
  adapters: Pick<
    SocketAppAdapters,
    | 'appendSystemMessage'
    | 'chat'
    | 'timelineId'
    | 'setAgentWorking'
    | 'setTimeline'
    | 'setToolInterventions'
    | 'setPaymentRequest'
    | 'setPaymentStatus'
    | 'setComposerAiState'
    | 'onNotificationInbox'
    | 'onAgentPermissions'
  >;
  onSessionRunState?: (sessionId: string, running: boolean) => void;
}): void {
  const { message, pendingRequests, adapters, onSessionRunState } = params;
  const pending = pendingRequests.get(message.requestId);

  switch (message.type) {
    case 'notification_inbox':
      adapters.onNotificationInbox?.(message.inbox);

      return;
    case 'fragment_invalidated':
      queueWebFragmentRefresh(message.key);

      return;
    case 'agent_permissions':
      adapters.onAgentPermissions?.(message);

      if (message.sessionId !== adapters.timelineId()) {
        return;
      }

      adapters.setTimeline((items) => [
        ...items.filter((item) => !item.id.startsWith('opencode-permission:')),
        ...message.permissions.map(({ requestId, prompt }) => ({
          id: requestId,
          type: 'prompt' as const,
          requestId,
          text: null,
          web: prompt,
        })),
      ]);

      return;
    case 'session_run_state':
      adapters.setComposerAiState((state) =>
        state?.currentSessionId === message.sessionId
          ? {
              ...state,
              sessionRunning: message.view.running,
              runControl: message.view,
            }
          : state,
      );

      if (adapters.timelineId() === message.sessionId) {
        adapters.setAgentWorking(message.view.running);
      }

      onSessionRunState?.(message.sessionId, message.view.running);

      return;
    case 'chat_started':
      adapters.chat.registerChatRequest?.(message.requestId, message.sessionId);

      if (adapters.timelineId() === message.sessionId) {
        adapters.setTimeline((items) =>
          items.some((item) => item.id === `${message.requestId}-user`)
            ? items
            : [
                ...items,
                {
                  id: `${message.requestId}-user`,
                  type: 'chat',
                  role: 'user',
                  text: message.content,
                },
              ],
        );
      }

      return;
    case 'process_restart':
      showProcessRestartNotice({
        view: message.view,
        setTimeline: adapters.setTimeline,
      });

      return;
    case 'session_title_updated':
      adapters.setComposerAiState((state) => {
        if (!state || state.workspace !== message.workspace) {
          return state;
        }

        return {
          ...state,
          currentSessionTitle:
            state.currentSessionId === message.sessionId
              ? message.title
              : state.currentSessionTitle,
          recentSessions: state.recentSessions.map((session) =>
            session.id === message.sessionId
              ? { ...session, title: message.title }
              : session,
          ),
        };
      });

      return;
    case 'composer_ai_state_updated':
      adapters.setComposerAiState((state) =>
        state?.currentSessionId === message.sessionId ? message.state : state,
      );

      return;
    case 'commands_result':
      pending?.onCommandsResult?.(message);

      return;
    case 'composer_ai_state_result':
      pending?.onComposerAiStateResult?.(message);

      return;
    case 'timeline_events_result':
      pending?.onTimelineEventsResult?.(message);

      return;
    case 'capability_providers_result':
      pending?.onCapabilityProvidersResult?.(message);

      return;
    case 'capability_result':
      pending?.onCapabilityResult?.(message);

      return;
    case 'command_result':
      pending?.onCommandResult?.(message);

      return;
    case 'prompt':
      pending?.onPrompt?.(message);

      return;
    case 'payment_request':
      adapters.setPaymentRequest(message.payment);

      return;
    case 'payment_status':
      adapters.setPaymentStatus(message.status);

      if (message.status.state === 'success') {
        adapters.setPaymentRequest((current) =>
          current?.attemptId === message.status.attemptId ? null : current,
        );
      }

      return;
    case 'chat_stream_chunk': {
      const chunk = message.chunk;
      pending?.onStreamChunk?.(message);

      if (message.sessionId !== adapters.timelineId()) {
        return;
      }

      logChatDebug('socket.chat_stream_chunk', {
        requestId: message.requestId,
        kind: chunk.kind,
      });

      if (chunk.kind === 'status') {
        adapters.setAgentWorking(chunk.phase === 'started');

        return;
      }

      if (chunk.kind === 'error') {
        adapters.setAgentWorking(false);
        adapters.appendSystemMessage(chunk.message);

        return;
      }

      if (chunk.kind === 'diff') {
        adapters.chat.handleStreamDiff(message.requestId, chunk.files);

        return;
      }

      if (chunk.kind === 'tool') {
        adapters.chat.handleStreamTool(message.requestId, chunk.tool);

        return;
      }

      if (chunk.kind === 'reasoning_delta') {
        adapters.chat.handleStreamReasoningDelta(message.requestId, chunk.text);

        return;
      }

      if (chunk.kind === 'summary') {
        adapters.chat.handleStreamSummary(
          message.requestId,
          chunk.id,
          chunk.text,
        );

        return;
      }

      if (chunk.kind !== 'text_delta') {
        return;
      }

      adapters.chat.handleStreamTextDelta(message.requestId, chunk.text);

      return;
    }

    case 'intervention_request': {
      const intervention = message.intervention;

      adapters.setToolInterventions((current) => ({
        ...current,
        [intervention.callId]: intervention,
      }));

      if (intervention.sessionId !== adapters.timelineId()) {
        return;
      }

      adapters.setTimeline((current) => {
        if (
          current.some(
            (item) =>
              item.type === 'tool' && item.tool.callId === intervention.callId,
          )
        ) {
          return current;
        }

        return [
          ...current,
          {
            id: `intervention-tool-${intervention.callId}`,
            type: 'tool',
            tool: {
              id: intervention.callId,
              callId: intervention.callId,
              tool: intervention.tool,
              status: intervention.phase === 'before' ? 'pending' : 'completed',
              input: intervention.args,
              title: null,
              raw: null,
              output: intervention.output,
              error: null,
            },
          },
        ];
      });

      return;
    }

    case 'chat_result':
      if (message.sessionId !== adapters.timelineId()) {
        return;
      }

      logChatDebug('socket.chat_result', {
        requestId: message.requestId,
        hasPending: pending !== undefined,
        outputLength: message.output.length,
      });

      pending?.onChatResult?.(message);

      return;
    case 'done':
      pending?.onDone?.(message);
      pendingRequests.delete(message.requestId);
      adapters.chat.clearRequest(message.requestId);

      return;
    case 'error':
      logChatDebug('socket.error', {
        requestId: message.requestId,
        hasPending: pending !== undefined,
        message: message.message,
      });

      pending?.onError?.(message);
      pendingRequests.delete(message.requestId);
      adapters.chat.clearRequest(message.requestId);

      if (pending?.suppressErrorUi) {
        console.error('WebSocket request failed:', message.message);
      } else {
        adapters.appendSystemMessage(message.message);
      }

      return;
  }
}
