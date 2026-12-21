// ---------------------------------------------------------------------------
// backends/agent-stream-chunk.ts — Normalized streaming chunks (web + SDK)
// ---------------------------------------------------------------------------

import { debug, log } from '../logger';
import type { WebNodeRoot } from '../web/ui-schema';

import {
  createOpenCodeParseState,
  parseOpenCodePart,
  parseOpenCodeUpdatedPart,
  rememberOpenCodePartType,
  rememberOpenCodeAssistantMessage,
  segmentSummary,
  type OpenCodeParseState,
} from './opencode-parts';

export type AgentFileDiff = {
  file: string;
  patch: string;
  additions: number;
  deletions: number;
  status: 'added' | 'deleted' | 'modified' | null;
};

export type AgentToolCall = {
  id: string;
  callId: string;
  tool: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  input: Record<string, unknown>;
  title: string | null;
  raw: string | null;
  output: string | null;
  error: string | null;
  files?: AgentFileDiff[];
};

export type AgentStreamChunk =
  | { kind: 'text_delta'; text: string }
  | { kind: 'reasoning_delta'; text: string }
  | { kind: 'summary'; id: string; text: string }
  | { kind: 'diff'; files: AgentFileDiff[] }
  | { kind: 'tool'; tool: AgentToolCall }
  | {
      kind: 'question';
      requestId: string;
      sessionId: string;
      prompt: WebNodeRoot;
    }
  | { kind: 'question_closed'; requestId: string }
  | { kind: 'status'; phase: 'started' | 'completed'; message: string | null }
  | { kind: 'error'; message: string };

export type OpencodeStreamLogState = {
  sessionId: string;
  warnOnceTypes: Set<string>;
  parseState: OpenCodeParseState;
};

export function createOpencodeStreamLogState(
  sessionId: string,
): OpencodeStreamLogState {
  return {
    sessionId,
    warnOnceTypes: new Set(),
    parseState: createOpenCodeParseState(),
  };
}

/**
 * Event types we drop with no log line — high-frequency or transport noise.
 * Intentionally ignored prefixes / session-scoped types are also silent;
 * only events that fall through to the bottom get logUnknownOnce (warn).
 */
const SILENT_STREAM_EVENT_TYPES = new Set<string>([
  'server.connected',
  'server.heartbeat',
  'sync',
]);

function previewPayload(value: unknown, maxLen: number): string {
  try {
    const s = JSON.stringify(value);

    return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
  } catch {
    return String(value).slice(0, maxLen);
  }
}

function logUnknownOnce(
  logState: OpencodeStreamLogState,
  eventType: string,
  payload: unknown,
): void {
  const key = `${logState.sessionId}:${eventType}`;

  if (logState.warnOnceTypes.has(key)) {
    return;
  }

  logState.warnOnceTypes.add(key);

  log.warn(
    `opencode-sdk stream: unknown or malformed event "${eventType}" for session ${logState.sessionId}: ${previewPayload(payload, 240)}`,
  );
}

function logIgnoredOnce(
  logState: OpencodeStreamLogState,
  eventType: string,
  reason: string,
  payload: unknown,
): void {
  const key = `${logState.sessionId}:ignored:${eventType}:${reason}`;

  if (logState.warnOnceTypes.has(key)) {
    return;
  }

  logState.warnOnceTypes.add(key);

  debug(
    `opencode-sdk stream: ignored event "${eventType}" (${reason}) for session ${logState.sessionId}`,
    previewPayload(payload, 240),
  );
}

export function extractSessionErrorMessage(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return 'Session error';
  }

  const rec = error as Record<string, unknown>;

  const data =
    rec.data && typeof rec.data === 'object'
      ? (rec.data as Record<string, unknown>)
      : null;

  const direct = data?.message ?? rec.message ?? rec.reason ?? rec.body;

  if (typeof direct === 'string' && direct.length > 0) {
    return direct;
  }

  const status =
    data?.statusCode ??
    rec.status ??
    rec.statusCode ??
    rec.status_code ??
    rec.code;

  if (status === 429 || status === '429') {
    return 'AI provider rate limit: 429';
  }

  if (rec.name === 'MessageAbortedError') {
    return 'Request aborted';
  }

  if (rec.name === 'MessageOutputLengthError') {
    return 'Model output exceeded maximum length';
  }

  return 'Session error';
}

function extractUpdatedAssistantErrorMessage(
  properties: Record<string, unknown>,
): string | null {
  const info = properties.info;

  if (!info || typeof info !== 'object') {
    return null;
  }

  const message = info as Record<string, unknown>;

  if (message.role !== 'assistant' || message.error == null) {
    return null;
  }

  return extractSessionErrorMessage(message.error);
}

function sessionRetrySummary(
  status: Record<string, unknown>,
): { id: string; text: string } | null {
  if (status.type !== 'retry') {
    return null;
  }

  const attempt = typeof status.attempt === 'number' ? status.attempt : null;

  const message =
    typeof status.message === 'string' && status.message.length > 0
      ? status.message
      : 'AI provider request failed; retrying';

  const attemptText = attempt === null ? '' : ` attempt ${attempt}`;

  return {
    id: `status-retry-${attempt ?? 'unknown'}`,
    text: `↻ Retry${attemptText}: ${message}`,
  };
}

export function coerceFileDiff(value: unknown): AgentFileDiff | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const rec = value as Record<string, unknown>;

  if (typeof rec.file !== 'string' || typeof rec.patch !== 'string') {
    return null;
  }

  const status =
    rec.status === 'added' ||
    rec.status === 'deleted' ||
    rec.status === 'modified'
      ? rec.status
      : null;

  return {
    file: rec.file,
    patch: rec.patch,
    additions: typeof rec.additions === 'number' ? rec.additions : 0,
    deletions: typeof rec.deletions === 'number' ? rec.deletions : 0,
    status,
  };
}

function isMatchingSession(
  properties: Record<string, unknown>,
  sessionId: string,
): boolean {
  const directSessionId = properties.sessionID;

  if (typeof directSessionId === 'string') {
    return directSessionId === sessionId;
  }

  const part = properties.part;

  if (part && typeof part === 'object') {
    const partSessionId = (part as { sessionID?: unknown }).sessionID;

    if (typeof partSessionId === 'string') {
      return partSessionId === sessionId;
    }
  }

  const info = properties.info;

  if (info && typeof info === 'object') {
    const infoSessionId = (info as { sessionID?: unknown }).sessionID;

    if (typeof infoSessionId === 'string') {
      return infoSessionId === sessionId;
    }
  }

  return true;
}

/**
 * True when the event carries a session id (directly, or nested in
 * `info`/`part`). Global server events such as `plugin.added` or
 * `catalog.updated` have no session scope, so warning about them as
 * if they belonged to the streamed session is noise — they are
 * downgraded to a debug-level ignore at the fallback below.
 */
function hasSessionScope(properties: unknown): boolean {
  if (!properties || typeof properties !== 'object') {
    return false;
  }

  const p = properties as Record<string, unknown>;

  if (typeof p.sessionID === 'string') {
    return true;
  }

  for (const key of ['info', 'part'] as const) {
    const nested = p[key];

    if (
      nested &&
      typeof nested === 'object' &&
      typeof (nested as { sessionID?: unknown }).sessionID === 'string'
    ) {
      return true;
    }
  }

  return false;
}

function partType(properties: Record<string, unknown>): string | null {
  const part = properties.part;

  if (!part || typeof part !== 'object') {
    return null;
  }

  const type = (part as { type?: unknown }).type;

  return typeof type === 'string' ? type : null;
}

function partId(properties: Record<string, unknown>): string | null {
  const directPartId = properties.partID ?? properties.partId;

  if (typeof directPartId === 'string' && directPartId.length > 0) {
    return directPartId;
  }

  const part = properties.part;

  if (!part || typeof part !== 'object') {
    return null;
  }

  const id = (part as { id?: unknown }).id;

  return typeof id === 'string' && id.length > 0 ? id : null;
}

function rememberedPartType(
  logState: OpencodeStreamLogState,
  properties: Record<string, unknown>,
): string | null {
  const inlineType = partType(properties);

  if (inlineType) {
    return inlineType;
  }

  const id = partId(properties);

  return id ? (logState.parseState.partTypesById.get(id) ?? null) : null;
}

function bufferUnknownTextDelta(
  logState: OpencodeStreamLogState,
  properties: Record<string, unknown>,
  delta: string,
): boolean {
  const id = partId(properties);

  if (!id) {
    return false;
  }

  const previous =
    logState.parseState.pendingUnknownTextDeltasByPartId.get(id) ?? '';

  logState.parseState.pendingUnknownTextDeltasByPartId.set(
    id,
    previous + delta,
  );

  return true;
}

function clearPendingUnknownTextDelta(
  logState: OpencodeStreamLogState,
  properties: Record<string, unknown>,
): void {
  const id = partId(properties);

  if (!id) {
    return;
  }

  logState.parseState.pendingUnknownTextDeltasByPartId.delete(id);
}

function flushPendingUnknownTextDeltas(
  logState: OpencodeStreamLogState,
): AgentStreamChunk[] {
  const chunks = Array.from(
    logState.parseState.pendingUnknownTextDeltasByPartId.values(),
  )
    .filter((text) => text.length > 0)
    .map((text): AgentStreamChunk => ({ kind: 'text_delta', text }));

  logState.parseState.pendingUnknownTextDeltasByPartId.clear();

  return chunks;
}

function hasOpenAiEncryptedReasoning(part: Record<string, unknown>): boolean {
  const metadata = part.metadata;

  if (!metadata || typeof metadata !== 'object') {
    return false;
  }

  const openai = (metadata as { openai?: unknown }).openai;

  if (!openai || typeof openai !== 'object') {
    return false;
  }

  return (
    typeof (openai as { reasoningEncryptedContent?: unknown })
      .reasoningEncryptedContent === 'string'
  );
}

function noUpdatedPartChunkReason(
  part: unknown,
  state: OpenCodeParseState,
): string | null {
  if (!part || typeof part !== 'object') {
    return null;
  }

  const partRec = part as Record<string, unknown>;
  const type = typeof partRec.type === 'string' ? partRec.type : '';

  if (type !== 'text' && type !== 'reasoning') {
    return null;
  }

  const parsed = parseOpenCodePart(part);

  if (!parsed || (parsed.kind !== 'text' && parsed.kind !== 'reasoning')) {
    return `known ${type} part was malformed or missing required fields`;
  }

  const textLength = parsed.text.length;

  if (textLength === 0) {
    return type === 'reasoning' && hasOpenAiEncryptedReasoning(partRec)
      ? 'reasoning update has encrypted provider metadata but no visible text'
      : `known ${type} update has empty text`;
  }

  if (!state.assistantMessageIds.has(parsed.messageId)) {
    return `known ${type} update arrived before assistant message metadata was recorded`;
  }

  const previousLength = state.partTextLengths.get(parsed.partId) ?? 0;

  if (textLength <= previousLength) {
    return `known ${type} update has no new text (${textLength} <= ${previousLength})`;
  }

  return `known ${type} update produced no chunk after dedupe`;
}

function rememberTextDelta(
  logState: OpencodeStreamLogState,
  properties: Record<string, unknown>,
  delta: string,
): void {
  const part = properties.part;

  const partRec =
    part && typeof part === 'object' ? (part as Record<string, unknown>) : null;

  const partId =
    (typeof properties.partID === 'string' && properties.partID) ||
    (typeof properties.partId === 'string' && properties.partId) ||
    (typeof partRec?.id === 'string' && partRec.id) ||
    null;

  if (partId) {
    const previousLength = logState.parseState.partTextLengths.get(partId) ?? 0;

    logState.parseState.partTextLengths.set(
      partId,
      previousLength + delta.length,
    );
  }
}

function segmentToChunk(
  segment: ReturnType<typeof parseOpenCodePart>,
): AgentStreamChunk | null {
  if (!segment) {
    return null;
  }

  switch (segment.kind) {
    case 'text':
      return { kind: 'text_delta', text: segment.text };
    case 'reasoning':
      return { kind: 'reasoning_delta', text: segment.text };
    case 'tool':
      debug('opencode-sdk stream: tool update', {
        tool: segment.tool.tool,
        status: segment.tool.status,
        callId: segment.tool.callId,
      });

      return { kind: 'tool', tool: segment.tool };
    case 'step_start':
      return { kind: 'status', phase: 'started', message: null };
    case 'step_finish':
      return { kind: 'status', phase: 'completed', message: null };
    case 'patch':
      return null;
    case 'file':
    case 'subtask':
    case 'agent':
    case 'retry':
    case 'compaction': {
      const text = segmentSummary(segment);

      return text ? { kind: 'summary', id: segment.partId, text } : null;
    }
  }
}

/**
 * Map a single OpenCode `/event` SSE payload (SDK `Event` union shape) to a
 * normalized chunk, or `null` when the event should not be forwarded.
 */
export function mapOpencodeSsePayloadToChunk(
  raw: unknown,
  sessionId: string,
  logState: OpencodeStreamLogState,
): AgentStreamChunk[] {
  if (!raw || typeof raw !== 'object') {
    logUnknownOnce(logState, '(non-object)', raw);

    return [];
  }

  const root = raw as Record<string, unknown>;

  const rec =
    root.payload && typeof root.payload === 'object'
      ? (root.payload as Record<string, unknown>)
      : root;

  const eventType = typeof rec.type === 'string' ? rec.type : '';
  const properties = rec.properties;

  if (!eventType) {
    logUnknownOnce(logState, '(missing-type)', raw);

    return [];
  }

  if (SILENT_STREAM_EVENT_TYPES.has(eventType)) {
    return [];
  }

  if (eventType === 'message.part.delta') {
    if (!properties || typeof properties !== 'object') {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const p = properties as Record<string, unknown>;

    if (typeof p.sessionID !== 'string' || p.sessionID !== sessionId) {
      logIgnoredOnce(logState, eventType, 'different session', raw);

      return [];
    }

    if (typeof p.delta !== 'string' || p.delta.length === 0) {
      return [];
    }

    const field = typeof p.field === 'string' ? p.field : '';

    const knownPartType = rememberedPartType(logState, p);

    if (field === 'text' && knownPartType === 'reasoning') {
      rememberTextDelta(logState, p, p.delta);

      return [{ kind: 'reasoning_delta', text: p.delta }];
    }

    if (field === 'text' && knownPartType === 'text') {
      rememberTextDelta(logState, p, p.delta);

      return [{ kind: 'text_delta', text: p.delta }];
    }

    if (field === 'text' && knownPartType === null) {
      if (bufferUnknownTextDelta(logState, p, p.delta)) {
        logIgnoredOnce(
          logState,
          eventType,
          'buffering text delta until part type is known',
          raw,
        );

        return [];
      }

      rememberTextDelta(logState, p, p.delta);

      return [{ kind: 'text_delta', text: p.delta }];
    }

    if (field === 'reasoning') {
      rememberTextDelta(logState, p, p.delta);

      return [{ kind: 'reasoning_delta', text: p.delta }];
    }

    logIgnoredOnce(
      logState,
      eventType,
      `unsupported delta field ${field}`,
      raw,
    );

    return [];
  }

  if (eventType === 'session.status') {
    if (!properties || typeof properties !== 'object') {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const p = properties as Record<string, unknown>;

    if (typeof p.sessionID !== 'string' || p.sessionID !== sessionId) {
      logIgnoredOnce(logState, eventType, 'different session', raw);

      return [];
    }

    const status = p.status;

    if (
      status &&
      typeof status === 'object' &&
      (status as { type?: string }).type === 'busy'
    ) {
      return [
        {
          kind: 'status',
          phase: 'started',
          message: null,
        },
      ];
    }

    if (status && typeof status === 'object') {
      const retrySummary = sessionRetrySummary(
        status as Record<string, unknown>,
      );

      if (retrySummary) {
        return [
          {
            kind: 'summary',
            id: `${sessionId}-${retrySummary.id}`,
            text: retrySummary.text,
          },
        ];
      }
    }

    logIgnoredOnce(logState, eventType, 'non-busy session status', raw);

    return [];
  }

  if (eventType === 'session.idle') {
    if (!properties || typeof properties !== 'object') {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const p = properties as Record<string, unknown>;

    if (typeof p.sessionID !== 'string' || p.sessionID !== sessionId) {
      logIgnoredOnce(logState, eventType, 'different session', raw);

      return [];
    }

    return [
      ...flushPendingUnknownTextDeltas(logState),
      { kind: 'status', phase: 'completed', message: null },
    ];
  }

  if (eventType === 'message.part.updated') {
    if (!properties || typeof properties !== 'object') {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const p = properties as Record<string, unknown>;

    if (!isMatchingSession(p, sessionId)) {
      logIgnoredOnce(logState, eventType, 'different session', raw);

      return [];
    }

    rememberOpenCodePartType(p.part, logState.parseState);

    const segment = parseOpenCodeUpdatedPart(p.part, logState.parseState);
    const chunk = segmentToChunk(segment);

    if (chunk) {
      clearPendingUnknownTextDelta(logState, p);

      return [chunk];
    }

    const noChunkReason = noUpdatedPartChunkReason(p.part, logState.parseState);

    if (noChunkReason) {
      logIgnoredOnce(logState, eventType, noChunkReason, raw);

      return [];
    }

    const part =
      p.part && typeof p.part === 'object'
        ? (p.part as { type?: unknown })
        : null;

    logIgnoredOnce(
      logState,
      eventType,
      `unsupported part type ${typeof part?.type === 'string' ? part.type : ''}`,
      raw,
    );

    return [];
  }

  if (eventType === 'session.error') {
    if (!properties || typeof properties !== 'object') {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const p = properties as Record<string, unknown>;

    if (typeof p.sessionID !== 'string' || p.sessionID !== sessionId) {
      logIgnoredOnce(logState, eventType, 'different session', raw);

      return [];
    }

    const message = extractSessionErrorMessage(p.error);

    debug(
      'opencode-sdk stream: session.error payload',
      previewPayload(raw, 10_000),
    );

    return [{ kind: 'error', message }];
  }

  if (eventType === 'session.diff') {
    if (!properties || typeof properties !== 'object') {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const p = properties as Record<string, unknown>;

    if (typeof p.sessionID !== 'string' || p.sessionID !== sessionId) {
      logIgnoredOnce(logState, eventType, 'different session', raw);

      return [];
    }

    if (!Array.isArray(p.diff)) {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const files = p.diff
      .map(coerceFileDiff)
      .filter((file): file is AgentFileDiff => file !== null);

    debug('opencode-sdk stream: session.diff', {
      sessionId,
      rawFiles: p.diff.length,
      files: files.length,
    });

    return files.length > 0 ? [{ kind: 'diff', files }] : [];
  }

  if (eventType === 'message.updated') {
    if (!properties || typeof properties !== 'object') {
      logUnknownOnce(logState, eventType, raw);

      return [];
    }

    const p = properties as Record<string, unknown>;

    if (!isMatchingSession(p, sessionId)) {
      logIgnoredOnce(logState, eventType, 'different session', raw);

      return [];
    }

    rememberOpenCodeAssistantMessage(p, logState.parseState);

    const assistantError = extractUpdatedAssistantErrorMessage(p);

    if (assistantError) {
      debug(
        'opencode-sdk stream: message.updated assistant error payload',
        previewPayload(raw, 10_000),
      );

      return [{ kind: 'error', message: assistantError }];
    }

    logIgnoredOnce(logState, eventType, 'message metadata update', raw);

    return [];
  }

  const ignoredPrefixes = [
    'tui.',
    'lsp.',
    'installation.',
    'project.',
    'server.',
    'global.',
    'file.',
    'vcs.',
    'mcp.',
    'pty.',
    'worktree.',
    'workspace.',
    'todo.',
    'question.',
    'command.',
    'plugin.',
    'catalog.',
    'reference.',
    'integration.',
    'models-dev.',
    'session.next.',
  ];

  for (const prefix of ignoredPrefixes) {
    if (eventType.startsWith(prefix)) {
      logIgnoredOnce(logState, eventType, `ignored prefix ${prefix}`, raw);

      return [];
    }
  }

  const sessionScoped = [
    'session.compacted',
    'session.created',
    'session.updated',
    'session.deleted',
    'message.updated',
    'message.removed',
    'message.part.removed',
  ];

  if (sessionScoped.includes(eventType)) {
    if (
      properties &&
      typeof properties === 'object' &&
      typeof (properties as { sessionID?: string }).sessionID === 'string' &&
      (properties as { sessionID: string }).sessionID !== sessionId
    ) {
      return [];
    }

    logIgnoredOnce(
      logState,
      eventType,
      'session-scoped event without stream chunk',
      raw,
    );

    return [];
  }

  // Unknown types with no session scope are global server events
  // (e.g. a newer `opencode serve` than the pinned SDK) broadcast to
  // every directory subscriber. They cannot affect this session's
  // stream, so ignore them at debug level instead of warning.
  // Session-scoped unknowns still fall through to the warn below.
  if (!hasSessionScope(properties)) {
    logIgnoredOnce(logState, eventType, 'non-session event', raw);

    return [];
  }

  logUnknownOnce(logState, eventType, raw);

  return [];
}
