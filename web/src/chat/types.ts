import type { Accessor, Setter } from 'solid-js';

import type { TimelineFileDiff, TimelineToolCall } from '@src/timeline/types';

import type { PendingRequest } from '../socket/types';
import type { TimelineItem } from '../types';

export type ChatAdapters = {
  timelineId: Accessor<string>;
  setTimeline: Setter<TimelineItem[]>;
  createId: () => string;
  pendingRequests: Map<string, PendingRequest>;
  sendSocketMessage: (message: unknown) => void;
  appendSystemMessage: (text: string) => void;
  setAgentWorking: Setter<boolean>;
  setPromptForSession: (sessionId: string, requestId: string) => void;
  setSessionDiffFiles: Setter<TimelineFileDiff[]>;
  chatRunStatus: Accessor<ChatRunStatus>;
  setChatRunStatus: (status: ChatRunStatus) => void;
  onChatResult: () => void;
};

export type ChatRunStatus = 'idle' | 'interrupted';

export type ChatHook = {
  registerChatRequest?: (requestId: string, sessionId: string) => void;
  appendUserMessage: (text: string) => void;
  cancelChat: () => void;
  clearRequest: (requestId: string) => void;
  handleChatResult: (props: {
    requestId: string;
    output: string;
    cancelled?: boolean;
  }) => void;
  handleStreamReasoningDelta: (requestId: string, deltaText: string) => void;
  handleStreamSummary: (requestId: string, id: string, text: string) => void;
  handleStreamDiff: (requestId: string, files: TimelineFileDiff[]) => void;
  handleStreamTool: (requestId: string, tool: TimelineToolCall) => void;
  handleStreamTextDelta: (requestId: string, deltaText: string) => void;
  sendChat: (text: string) => void;
  sendPromptAnswer: (requestId: string, answer: string) => void;
};
