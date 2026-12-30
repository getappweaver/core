import { AsyncLocalStorage } from 'node:async_hooks';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// backends/opencode-sdk.ts — OpenCode via @opencode-ai/sdk (managed servers)
// ---------------------------------------------------------------------------
import { createOpencodeClient } from '@opencode-ai/sdk/v2';
import { spawn, spawnSync, type Subprocess } from 'bun';

import type { AiModelRuntimeConfig } from '@src/capabilities/ai-model-source.v1';
import { CORE_MODEL_SOURCE_PROVIDER_ID } from '@src/db/model-source';

import { debug, log, stripAnsi } from '../logger';
import { dmBotRoot } from '../paths';
import type { WebNode, WebNodeRoot } from '../web/ui-schema';

import { buildAgentRuntimeContent } from './agent-runtime-context';
import {
  coerceFileDiff,
  createOpencodeStreamLogState,
  extractSessionErrorMessage,
  mapOpencodeSsePayloadToChunk,
  type AgentFileDiff,
  type AgentStreamChunk,
} from './agent-stream-chunk';
import { serializeChatCompletionMessages } from './chat-completion';
import { getOpencodeInterventionEnvironment } from './opencode-intervention';
import {
  composeOpencodeRuntimeConfig,
  readCanonicalOpencodeConfigSync,
  runtimeConfigSignature,
} from './opencode-managed-config';
import {
  isOpenCodeSessionCompletionEvent,
  parseOpenCodeMessage,
  segmentsToOutputs,
  unwrapOpenCodeEventRecord,
} from './opencode-parts';
import { trackOpenCodePermissions } from './opencode-permissions';
import {
  createStreamDebugMetrics,
  logStreamDebugSummary,
  recordStreamDebugChunk,
} from './stream-debug';
import type {
  AgentBackend,
  AgentErrorResult,
  AgentRunResult,
  AgentSuccessResult,
  OutputSegment,
  RunMessageProps,
} from './types';

type SdkInstance = {
  client: ReturnType<typeof createOpencodeClient>;
  server: {
    close(): void;
    closeAndWait(): Promise<void>;
  };
};

let sdk: SdkInstance | null = null;
let sdkInitPromise: Promise<SdkInstance> | null = null;
const sourceSdkContext = new AsyncLocalStorage<SdkInstance>();
const sourceInstances = new Map<string, Promise<SdkInstance>>();
const readySourceServers = new Set<SdkInstance>();
const sourceRunCounts = new Map<string, number>();
const coreCanonicalRevisions = new Map<string, string>();
let lastStartedPort: number | null = null;
const lastResolvedModels = new Map<string, string>();
let opencodeSdkGeneration = 0;

export function getOpencodeSdkGeneration(): number {
  return opencodeSdkGeneration;
}

export function invalidateOpencodeCatalogCache(): void {
  opencodeSdkGeneration += 1;
}

const DEFAULT_PORT_START = 4099;
const DEFAULT_PORT_COUNT = 12;
const SERVER_START_TIMEOUT_MS = 30_000;
const ABORT_SETTLE_DELAY_MS = 250;
const ABORT_SETTLE_POLL_MS = 100;
const ABORT_SETTLE_TIMEOUT_MS = 10_000;

class OpenCodeServerStartTimeoutError extends Error {
  constructor() {
    super(
      `Timeout waiting for server to start after ${SERVER_START_TIMEOUT_MS}ms`,
    );

    this.name = 'OpenCodeServerStartTimeoutError';
  }
}

type PortAvailability =
  | {
      available: true;
      error: null;
    }
  | {
      available: false;
      error: string;
    };

type OpencodeServerProcess = Subprocess<'ignore', 'pipe', 'pipe'>;

const activeServerProcesses = new Set<OpencodeServerProcess>();
let exitCleanupRegistered = false;

function terminateOpencodeServerProcess(
  proc: OpencodeServerProcess,
  signal: 'SIGTERM' | 'SIGKILL',
): void {
  if (
    proc.pid === process.pid ||
    proc.exitCode !== null ||
    proc.signalCode !== null
  ) {
    return;
  }

  if (proc.pid > 0) {
    const isWindows = process.platform === 'win32';
    const systemRoot = process.env.SystemRoot;

    const taskkill =
      systemRoot && isAbsolute(systemRoot)
        ? join(systemRoot, 'System32', 'taskkill.exe')
        : 'taskkill.exe';

    try {
      const result = spawnSync(
        isWindows
          ? [taskkill, '/PID', String(proc.pid), '/T', '/F']
          : [
              'pkill',
              signal === 'SIGTERM' ? '-TERM' : '-KILL',
              '-P',
              String(proc.pid),
            ],
        { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', timeout: 1_000 },
      );

      // Unlike pkill -P, taskkill /T includes the server itself.
      if (isWindows && result.success) {
        return;
      }
    } catch (err) {
      debug(`opencode-sdk: child process cleanup failed: ${errorMessage(err)}`);
    }
  }

  try {
    proc.kill(signal);
  } catch (err) {
    debug(`opencode-sdk: failed to stop server process: ${errorMessage(err)}`);
  }
}

function stopOpencodeServerProcess(proc: OpencodeServerProcess): void {
  activeServerProcesses.delete(proc);
  terminateOpencodeServerProcess(proc, 'SIGTERM');
}

function ensureProcessExitCleanupRegistered(): void {
  if (exitCleanupRegistered) {
    return;
  }

  exitCleanupRegistered = true;

  process.once('exit', () => {
    for (const proc of [...activeServerProcesses]) {
      stopOpencodeServerProcess(proc);
    }
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isTimeoutLikeError(err: unknown): boolean {
  return /\b(timeout|timed out|deadline|abort)\b/i.test(errorMessage(err));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type WaitForSessionIdleProps = {
  client: ReturnType<typeof createOpencodeClient>;
  sessionId: string;
  directory: string;
};

export class OpenCodeAbortCleanupError extends Error {
  constructor() {
    super(
      'OpenCode did not confirm cancellation cleanup. Queued prompts remain paused; try Continue after the session becomes idle.',
    );

    this.name = 'OpenCodeAbortCleanupError';
  }
}

async function waitForSessionIdleAfterAbort({
  client,
  sessionId,
  directory,
}: WaitForSessionIdleProps): Promise<void> {
  // session.abort() acknowledges the abort request before OpenCode has
  // necessarily finished unwinding the prompt. Do not let a replacement
  // prompt race that cleanup, or OpenCode can abort the replacement too.
  await sleep(ABORT_SETTLE_DELAY_MS);

  const deadline = Date.now() + ABORT_SETTLE_TIMEOUT_MS;
  let consecutiveIdleStatuses = 0;

  while (Date.now() < deadline) {
    const statusResult = await client.session
      .status({ directory })
      .catch((err) => {
        debug('opencode-sdk: status check after abort failed', String(err));

        return null;
      });

    const status = statusResult?.data
      ? (statusResult.data as Record<string, { type?: string }>)[sessionId]
      : undefined;

    // OpenCode removes idle sessions from the status map. Only a successful
    // full-map response can establish that absence means idle.
    if (
      statusResult?.data &&
      !statusResult.error &&
      (!status || status.type === 'idle')
    ) {
      consecutiveIdleStatuses += 1;

      if (consecutiveIdleStatuses >= 2) {
        debug('opencode-sdk: session idle after abort', { sessionId });

        return;
      }
    } else {
      consecutiveIdleStatuses = 0;
    }

    await sleep(ABORT_SETTLE_POLL_MS);
  }

  debug('opencode-sdk: timed out waiting for session idle after abort', {
    sessionId,
  });

  throw new OpenCodeAbortCleanupError();
}

function logSdkCallError({
  operation,
  sessionId,
  err,
}: {
  operation: string;
  sessionId: string;
  err: unknown;
}): void {
  const message = errorMessage(err);

  const prefix = isTimeoutLikeError(err)
    ? 'OpenCode SDK timeout/error'
    : 'OpenCode SDK error';

  log.warn(
    `${prefix} during ${operation} for session ${sessionId}: ${message}`,
  );
}

function sdkResultError(result: unknown): unknown | null {
  if (result === null || typeof result !== 'object' || !('error' in result)) {
    return null;
  }

  return (result as { error?: unknown }).error ?? null;
}

function getOpencodeServerCwd(): string {
  const configured = process.env.OPENCODE_SDK_SERVER_CWD?.trim();

  const directory =
    configured || join(process.cwd(), '.logs', 'opencode-sdk-server');

  mkdirSync(directory, { recursive: true });

  return directory;
}

function buildPortRange(start: number, count: number): number[] {
  const ports: number[] = [];

  for (let port = start; port <= 65535 && ports.length < count; port += 1) {
    ports.push(port);
  }

  return ports;
}

const DEFAULT_PORTS = buildPortRange(DEFAULT_PORT_START, DEFAULT_PORT_COUNT);

async function checkPortAvailability(port: number): Promise<PortAvailability> {
  return await new Promise((resolve) => {
    const server = createServer();

    function cleanup(): void {
      server.off('error', onError);
      server.off('listening', onListening);
    }

    function onError(err: NodeJS.ErrnoException): void {
      cleanup();
      resolve({ available: false, error: err.code ?? err.message });
    }

    function onListening(): void {
      cleanup();

      server.close(() => {
        resolve({ available: true, error: null });
      });
    }

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

function getPortProcessSummary(port: number): string | null {
  if (process.platform === 'win32') {
    return null;
  }

  let output: string;

  try {
    const result = spawnSync(['lsof', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: 1_000,
    });

    if (!result.success) {
      return null;
    }

    output = result.stdout.toString('utf8');
  } catch {
    // Port availability was already checked by binding. Diagnostics are optional.
    return null;
  }

  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length <= 1) {
    return null;
  }

  const processRows = lines.slice(1).map((line) => {
    const [command, pid, user] = line.split(/\s+/);

    return [command, pid ? `pid=${pid}` : null, user ? `user=${user}` : null]
      .filter((part): part is string => part !== null)
      .join(' ');
  });

  return processRows.join('; ');
}

function prioritizePorts(ports: number[]): number[] {
  if (lastStartedPort === null || !ports.includes(lastStartedPort)) {
    return ports;
  }

  return [lastStartedPort, ...ports.filter((port) => port !== lastStartedPort)];
}

export type OpencodeSdkContextStats = {
  tokensTotal: number;
  contextLimit: number | null;
  contextPercent: number | null;
  estimated: boolean;
};

export type OpencodeSetupAuthMethod = {
  type: string;
  label: string;
  prompts: unknown[];
};

export type OpencodeSetupProvider = {
  id: string;
  name: string;
  source: string;
  env: string[];
  configured: boolean;
  authMethods: OpencodeSetupAuthMethod[];
};

export type OpencodeSetupAuthStatus = {
  ok: true;
  providers: OpencodeSetupProvider[];
};

export type OpencodeSetupAuthorizeResult = {
  ok: true;
  providerID: string;
  methodIndex: number;
  url: string | null;
  code: string | null;
  method: string | null;
  instructions: string | null;
};

type StoredAuthJson = Record<string, unknown>;

type OpenCodeQuestion = {
  question: string;
  header: string;
  options: Array<{ label: string; description: string }>;
  multiple: boolean;
};

type OpenCodeQuestionRequest = {
  id: string;
  sessionId: string;
  questions: OpenCodeQuestion[];
};

type ReplyOpencodeSdkQuestionProps = {
  requestId: string;
  sessionId: string;
  cwd: string;
  answer: string;
};

function questionTextNode(value: string): WebNode {
  return { type: 'text', value };
}

function questionTextBlock(value: string, tone?: 'muted'): WebNode {
  return {
    type: 'element',
    tag: 'text',
    props: {
      whiteSpace: 'pre-wrap',
      ...(tone ? { tone } : {}),
    },
    children: [questionTextNode(value)],
  };
}

function buildQuestionPrompt(request: OpenCodeQuestionRequest): WebNodeRoot {
  const fieldNames = request.questions.map((_, index) => `answer-${index}`);

  const customFieldNames = request.questions.map(
    (_, index) => `answer-${index}-custom`,
  );

  const questionNodes = request.questions.map((question, index): WebNode => {
    const fieldName = fieldNames[index];

    return {
      type: 'element',
      tag: 'stack',
      props: { gap: 'xs' },
      children: [
        {
          type: 'element',
          tag: 'text',
          props: { weight: 'bold' },
          children: [questionTextNode(question.header)],
        },
        questionTextBlock(question.question),
        {
          type: 'element',
          tag: 'choiceField',
          props: {
            formFieldName: fieldName,
            choices: question.options.map((option) => option.label),
            choiceLabels: Object.fromEntries(
              question.options.map((option) => [option.label, option.label]),
            ),
            ...(question.multiple ? { multiple: true as const } : {}),
          },
        },
        ...question.options.map((option) =>
          questionTextBlock(`${option.label}: ${option.description}`, 'muted'),
        ),
        {
          type: 'element',
          tag: 'textArea',
          props: {
            formFieldName: customFieldNames[index],
            inputPlaceholder: 'Custom answer',
            maxRows: 2,
          },
        },
      ],
    };
  });

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'agent', subcommand: 'question' },
    tree: {
      type: 'element',
      tag: 'form',
      props: {
        action: {
          type: 'prompt_answer',
          value: '',
          valuesFromFields: fieldNames,
          customValuesFromFields: customFieldNames,
        },
      },
      children: [
        {
          type: 'element',
          tag: 'stack',
          props: { gap: 'md' },
          children: [
            ...questionNodes,
            {
              type: 'element',
              tag: 'button',
              props: {
                label: 'Answer',
                className: 'web-button',
                tone: 'warning',
                htmlType: 'submit',
              },
            },
          ],
        },
      ],
    },
  };
}

function parseQuestionAskedEvent(
  raw: unknown,
  sessionId: string,
): OpenCodeQuestionRequest | null {
  const rec = unwrapOpenCodeEventRecord(raw);

  if (rec?.type !== 'question.asked') {
    return null;
  }

  const properties = rec.properties;

  if (!properties || typeof properties !== 'object') {
    return null;
  }

  const value = properties as Record<string, unknown>;

  if (
    value.sessionID !== sessionId ||
    typeof value.id !== 'string' ||
    !Array.isArray(value.questions)
  ) {
    return null;
  }

  const questions = value.questions
    .map((entry): OpenCodeQuestion | null => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const question = entry as Record<string, unknown>;

      if (
        typeof question.question !== 'string' ||
        typeof question.header !== 'string' ||
        !Array.isArray(question.options)
      ) {
        return null;
      }

      const options = question.options
        .map((entry): OpenCodeQuestion['options'][number] | null => {
          if (!entry || typeof entry !== 'object') {
            return null;
          }

          const option = entry as Record<string, unknown>;

          return typeof option.label === 'string' &&
            typeof option.description === 'string'
            ? { label: option.label, description: option.description }
            : null;
        })
        .filter(
          (option): option is OpenCodeQuestion['options'][number] =>
            option !== null,
        );

      return {
        question: question.question,
        header: question.header,
        options,
        multiple: question.multiple === true,
      };
    })
    .filter((question): question is OpenCodeQuestion => question !== null);

  return questions.length > 0 ? { id: value.id, sessionId, questions } : null;
}

function parseClosedQuestionId(raw: unknown, sessionId: string): string | null {
  const event = unwrapOpenCodeEventRecord(raw);

  if (
    event?.type !== 'question.replied' &&
    event?.type !== 'question.rejected'
  ) {
    return null;
  }

  const properties = event.properties ?? event.data;

  if (!properties || typeof properties !== 'object') {
    return null;
  }

  const value = properties as Record<string, unknown>;

  return value.sessionID === sessionId && typeof value.requestID === 'string'
    ? value.requestID
    : null;
}

export async function replyOpencodeSdkQuestion({
  requestId,
  sessionId,
  cwd,
  answer,
}: ReplyOpencodeSdkQuestionProps): Promise<void> {
  const parsed = JSON.parse(answer) as unknown;

  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.every((value) => typeof value === 'string'),
    )
  ) {
    throw new Error('Invalid OpenCode question answer');
  }

  const { client } = await getOrInitSdk();

  const result = await client.question.reply({
    requestID: requestId,
    directory: cwd,
    answers: parsed,
  });

  const err = sdkResultError(result);

  if (err) {
    throw new Error(errorMessage(err));
  }

  debug('opencode-sdk: question answered', { sessionId, requestId });
}

function diffSignature(files: AgentFileDiff[]): string {
  return files
    .map(
      (file) =>
        `${file.file}\0${file.status ?? ''}\0${file.additions}\0${file.deletions}\0${file.patch}`,
    )
    .join('\0\0');
}

type StartNativeOpenCodeAuthProps = {
  directory: string;
  providerID: string;
  methodLabel: string;
};

function getPortsToTry(): number[] {
  const envPort = process.env.OPENCODE_SDK_PORT;

  if (envPort !== undefined && envPort !== '') {
    const n = parseInt(envPort, 10);

    if (Number.isNaN(n) || n < 1 || n > 65535) {
      log.warn(
        `opencode-sdk: invalid OPENCODE_SDK_PORT "${envPort}", using default ports`,
      );

      return DEFAULT_PORTS;
    }

    if (process.env.OPENCODE_SDK_STRICT_PORT === '1') {
      return [n];
    }

    return [
      n,
      ...buildPortRange(n + 1, DEFAULT_PORT_COUNT - 1),
      ...DEFAULT_PORTS,
    ].filter((port, index, ports) => ports.indexOf(port) === index);
  }

  return DEFAULT_PORTS;
}

async function createLocalOpencodeSdk(
  port: number,
  inlineConfig: Record<string, unknown> = {},
): Promise<SdkInstance> {
  const cwd = getOpencodeServerCwd();
  const pluginDir = join(cwd, '.opencode', 'plugins');

  mkdirSync(pluginDir, { recursive: true });

  copyFileSync(
    join(
      dmBotRoot,
      'templates',
      'opencode-plugins',
      'appweaver-intervention.ts',
    ),
    join(pluginDir, 'appweaver-intervention.ts'),
  );

  copyFileSync(
    join(dmBotRoot, 'templates', 'opencode-plugins', 'appweaver-system-log.ts'),
    join(pluginDir, 'appweaver-system-log.ts'),
  );

  copyFileSync(
    join(
      dmBotRoot,
      'templates',
      'opencode-plugins',
      'appweaver-parent-watchdog.ts',
    ),
    join(pluginDir, 'appweaver-parent-watchdog.ts'),
  );

  const interventionPluginPath = join(pluginDir, 'appweaver-intervention.ts');
  const watchdogPluginPath = join(pluginDir, 'appweaver-parent-watchdog.ts');
  const systemLogPluginPath = join(pluginDir, 'appweaver-system-log.ts');
  const systemLogEnabled = process.env.OPENCODE_SYSTEM_LOG === '1';

  const database = process.env.OPENCODE_DB?.trim() || join(cwd, 'opencode.db');
  const intervention = getOpencodeInterventionEnvironment();

  log.info(
    `opencode-sdk: installed AppWeaver OpenCode plugins in ${pluginDir}`,
  );

  ensureProcessExitCleanupRegistered();

  const proc = spawn(
    ['opencode', 'serve', '--hostname=127.0.0.1', `--port=${port}`],
    {
      cwd,
      env: {
        ...process.env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          ...inlineConfig,
          agent: {
            ...((inlineConfig.agent as Record<string, unknown>) ?? {}),
            title: { disable: true },
          },
          plugin: [
            ...(Array.isArray(inlineConfig.plugin) ? inlineConfig.plugin : []),
            pathToFileURL(watchdogPluginPath).href,
            pathToFileURL(interventionPluginPath).href,
            ...(systemLogEnabled
              ? [pathToFileURL(systemLogPluginPath).href]
              : []),
          ],
        }),
        OPENCODE_DB: database,
        APPWEAVER_ROOT: dmBotRoot,
        APPWEAVER_PARENT_PID: String(process.pid),
        APPWEAVER_INTERVENTION_URL: intervention.callbackUrl,
        APPWEAVER_INTERVENTION_TOKEN: intervention.token,
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  activeServerProcesses.add(proc);

  void proc.exited.finally(() => {
    activeServerProcesses.delete(proc);
  });

  const url = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      settled = true;
      stopOpencodeServerProcess(proc);
      reject(new OpenCodeServerStartTimeoutError());
    }, SERVER_START_TIMEOUT_MS);

    let output = '';
    let settled = false;

    function finishResolve(serverUrl: string): void {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      resolve(serverUrl);
    }

    function finishReject(error: Error): void {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      reject(error);
    }

    async function consumeStream(
      stream: ReadableStream<Uint8Array>,
      isStdout: boolean,
    ): Promise<void> {
      const reader = stream.getReader();
      const decoder = new TextDecoder();

      try {
        while (true) {
          const { value, done } = await reader.read();

          if (done) {
            break;
          }

          if (settled) {
            continue;
          }

          output += decoder.decode(value, { stream: true });

          if (!isStdout) {
            continue;
          }

          for (const line of output.split('\n')) {
            if (!line.startsWith('opencode server listening')) {
              continue;
            }

            const match = line.match(/on\s+(https?:\/\/[^\s]+)/);

            if (!match) {
              stopOpencodeServerProcess(proc);

              finishReject(
                new Error(`Failed to parse server url from output: ${line}`),
              );

              break;
            }

            finishResolve(match[1]);

            break;
          }
        }
      } catch (err) {
        if (!settled) {
          finishReject(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        reader.releaseLock();
      }
    }

    void consumeStream(proc.stdout, true);
    void consumeStream(proc.stderr, false);

    void proc.exited.then((code) => {
      finishReject(
        new Error(
          `Server exited with code ${code ?? 'unknown'}${
            output.trim() ? `\nServer output: ${output}` : ''
          }`,
        ),
      );
    });
  });

  return {
    client: createOpencodeClient({ baseUrl: url }),
    server: {
      close() {
        stopOpencodeServerProcess(proc);
      },
      async closeAndWait() {
        if (proc.exitCode !== null || proc.signalCode !== null) {
          activeServerProcesses.delete(proc);

          return;
        }

        stopOpencodeServerProcess(proc);

        let timeout: ReturnType<typeof setTimeout> | null = null;

        try {
          await Promise.race([
            proc.exited.then(() => undefined),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => {
                terminateOpencodeServerProcess(proc, 'SIGKILL');

                reject(
                  new Error(
                    'Managed OpenCode process did not exit after shutdown.',
                  ),
                );
              }, 5_000);
            }),
          ]);
        } finally {
          if (timeout) {
            clearTimeout(timeout);
          }
        }
      },
    },
  };
}

async function initSdk(): Promise<SdkInstance> {
  const ports = prioritizePorts(getPortsToTry());
  let lastError: Error | null = null;
  const occupiedPorts: string[] = [];

  for (const port of ports) {
    const availability = await checkPortAvailability(port);

    if (!availability.available) {
      const processSummary = getPortProcessSummary(port);
      const detail = processSummary ? ` (${processSummary})` : '';

      occupiedPorts.push(`${port}${detail}`);

      log.warn(
        `opencode-sdk: port ${port} is unavailable (${availability.error})${detail}; skipping`,
      );

      continue;
    }

    try {
      sdk = await createLocalOpencodeSdk(port);
      lastStartedPort = port;
      debug(`opencode-sdk: server started on port ${port}`);

      return sdk;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));

      if (lastError instanceof OpenCodeServerStartTimeoutError) {
        throw new Error(
          `OpenCode SDK server failed to start on port ${port}: ${lastError.message}`,
        );
      }

      if (port === ports[ports.length - 1]) {
        break;
      }

      debug(
        `opencode-sdk: port ${port} failed, trying next: ${lastError.message}`,
      );
    }
  }

  const hint =
    ports.length === 1
      ? `Port ${ports[0]} may be in use. Set OPENCODE_SDK_PORT to another port, or stop any running "opencode serve".`
      : `Ports ${ports.join(', ')} failed. Set OPENCODE_SDK_PORT to a free preferred port, set OPENCODE_SDK_STRICT_PORT=1 to disable fallback, or stop unused "opencode serve" processes.`;

  const occupiedHint =
    occupiedPorts.length > 0
      ? `\nPorts already in use: ${occupiedPorts.join(', ')}`
      : '';

  throw new Error(
    `OpenCode SDK server failed to start: ${lastError?.message ?? 'unknown'}.\n${hint}${occupiedHint}`,
  );
}

async function getSharedSdk(): Promise<SdkInstance> {
  if (sdk) {
    return sdk;
  }

  if (sdkInitPromise) {
    return sdkInitPromise;
  }

  sdkInitPromise = initSdk();

  try {
    return await sdkInitPromise;
  } finally {
    sdkInitPromise = null;
  }
}

async function getOrInitSdk(): Promise<SdkInstance> {
  return sourceSdkContext.getStore() ?? getSharedSdk();
}

/** Source processes are reused across sessions and retained until AppWeaver exits. */
export async function withOpencodeSource<T>(props: {
  workspaceRoot: string;
  providerId: string;
  config: AiModelRuntimeConfig;
  run: () => Promise<T>;
}): Promise<T> {
  const canonical = readCanonicalOpencodeConfigSync(props.workspaceRoot);
  const canonicalRevision = JSON.stringify(canonical);

  const key = JSON.stringify([
    props.workspaceRoot,
    props.providerId,
    runtimeConfigSignature(props.config),
    canonicalRevision,
  ]);

  // The existing shared server already serves Core sessions in both workspaces.
  if (
    props.providerId === CORE_MODEL_SOURCE_PROVIDER_ID &&
    props.config.kind === 'canonical-model' &&
    (coreCanonicalRevisions.get(props.workspaceRoot) ?? canonicalRevision) ===
      canonicalRevision
  ) {
    coreCanonicalRevisions.set(props.workspaceRoot, canonicalRevision);
    const core = await getSharedSdk();
    sourceRunCounts.set(key, (sourceRunCounts.get(key) ?? 0) + 1);

    try {
      return await sourceSdkContext.run(core, props.run);
    } finally {
      const remaining = (sourceRunCounts.get(key) ?? 1) - 1;

      if (remaining) {
        sourceRunCounts.set(key, remaining);
      } else {
        sourceRunCounts.delete(key);
      }
    }
  }

  let pending = sourceInstances.get(key);

  if (!pending) {
    pending = (async () => {
      const config = composeOpencodeRuntimeConfig(canonical, props.config);
      const instance = await createLocalOpencodeSdk(0, config);
      try {
        const health = await instance.client.global.health();

        if (!health.data?.healthy) {
          throw new Error('OpenCode source server failed its health check.');
        }

        if (props.config.kind === 'openai-compatible') {
          const providerConfig = props.config;

          const providers = await instance.client.config.providers({
            directory: props.workspaceRoot,
          });

          const available = (
            providers.data as
              | {
                  providers?: Array<{
                    id: string;
                    models?: Record<string, unknown>;
                  }>;
                }
              | undefined
          )?.providers?.some(
            (provider) =>
              provider.id === providerConfig.provider.id &&
              Object.hasOwn(provider.models ?? {}, providerConfig.model),
          );

          if (providers.error || !available) {
            throw new Error(
              'OpenCode source server did not load the selected provider.',
            );
          }
        }

        readySourceServers.add(instance);

        return instance;
      } catch (error) {
        await instance.server.closeAndWait();
        throw error;
      }
    })();

    sourceInstances.set(key, pending);

    void pending.catch(() => {
      if (sourceInstances.get(key) === pending) {
        sourceInstances.delete(key);
      }
    });
  }

  const instance = await pending;
  sourceRunCounts.set(key, (sourceRunCounts.get(key) ?? 0) + 1);

  try {
    return await sourceSdkContext.run(instance, props.run);
  } finally {
    const remaining = (sourceRunCounts.get(key) ?? 1) - 1;

    if (remaining) {
      sourceRunCounts.set(key, remaining);
    } else {
      sourceRunCounts.delete(key);
    }
  }
}

export function getOpencodeSourceRunCounts(): ReadonlyMap<string, number> {
  return new Map(sourceRunCounts);
}

export async function getOpencodeSdkClient(): Promise<SdkInstance['client']> {
  const instance = await getOrInitSdk();

  return instance.client;
}

export function getLastResolvedOpencodeModel(directory: string): string | null {
  return lastResolvedModels.get(directory) ?? null;
}

export async function getOpencodeWorkspaceModels(directory: string): Promise<{
  models: string[];
  configuredModel: string | null;
  defaultModel: string | null;
}> {
  const client = await getOpencodeSdkClient();

  const [config, catalog, providerStatus] = await Promise.all([
    client.config.get({ directory }),
    client.config.providers({ directory }),
    client.provider.list({ directory }),
  ]);

  if (
    config.error ||
    !config.data ||
    catalog.error ||
    !catalog.data ||
    providerStatus.error ||
    !providerStatus.data
  ) {
    throw new Error('Could not load OpenCode workspace models.');
  }

  const models = catalog.data.providers.flatMap((provider) =>
    Object.keys(provider.models ?? {}).map((id) => `${provider.id}/${id}`),
  );

  const configuredModel = config.data.model?.trim() || null;

  const defaultModel =
    [
      ...providerStatus.data.connected,
      ...catalog.data.providers.map((provider) => provider.id),
    ]
      .map((providerId) => {
        const modelId = catalog.data.default[providerId];

        return modelId ? `${providerId}/${modelId}` : null;
      })
      .find((id) => id !== null && models.includes(id)) ?? null;

  if (configuredModel ?? defaultModel) {
    lastResolvedModels.set(directory, (configuredModel ?? defaultModel)!);
  }

  return { models, configuredModel, defaultModel };
}

export async function areOpencodeSessionsIdle(
  directories: readonly string[],
): Promise<boolean> {
  if (!sdk && !sdkInitPromise) {
    return true;
  }

  const client = (await getOrInitSdk()).client;

  for (const directory of directories) {
    const result = await client.session.status({ directory });

    if (result.error || !result.data) {
      throw new Error(
        'Could not verify OpenCode session status before restart.',
      );
    }

    const statuses = (result.data ?? {}) as Record<string, { type?: string }>;

    if (
      Object.values(statuses).some(
        (status) => status.type === 'busy' || status.type === 'retry',
      )
    ) {
      return false;
    }
  }

  return true;
}

export async function restartOpencodeSdk(): Promise<void> {
  invalidateOpencodeCatalogCache();
  lastResolvedModels.clear();
  const current = sdk ?? (sdkInitPromise ? await sdkInitPromise : null);

  if (current) {
    sdk = null;
    sdkInitPromise = null;
    await current.server.closeAndWait();
  }

  const client = await getOpencodeSdkClient();
  const health = await client.global.health();

  if (!health.data?.healthy) {
    throw new Error('OpenCode failed its health check after restart.');
  }
}

export async function verifyOpencodeRuntimeProvider(props: {
  directory: string;
  providerId: string;
  modelId: string;
}): Promise<void> {
  const client = await getOpencodeSdkClient();
  const result = await client.config.providers({ directory: props.directory });

  const providers = (
    result.data as
      | { providers?: Array<{ id?: string; models?: Record<string, unknown> }> }
      | undefined
  )?.providers;

  if (
    result.error ||
    !providers?.some(
      (provider) =>
        provider.id === props.providerId &&
        Object.hasOwn(provider.models ?? {}, props.modelId),
    )
  ) {
    throw new Error('OpenCode did not load the active model-source provider.');
  }
}

function coerceAuthMethods(value: unknown): OpencodeSetupAuthMethod[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const raw = entry as {
        type?: unknown;
        label?: unknown;
        prompts?: unknown;
      };

      if (typeof raw.type !== 'string' || typeof raw.label !== 'string') {
        return null;
      }

      return {
        type: raw.type,
        label: raw.label,
        prompts: Array.isArray(raw.prompts) ? raw.prompts : [],
      };
    })
    .filter((entry): entry is OpencodeSetupAuthMethod => entry !== null);
}

export function getOpenCodeAuthJsonPath(): string {
  const dataHome = process.env.XDG_DATA_HOME?.trim();

  return join(
    dataHome && dataHome.length > 0
      ? dataHome
      : join(homedir(), '.local', 'share'),
    'opencode',
    'auth.json',
  );
}

export function readOpenCodeAuthJson(): StoredAuthJson {
  const path = getOpenCodeAuthJsonPath();

  if (!existsSync(path)) {
    return {};
  }

  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StoredAuthJson)
      : {};
  } catch (err) {
    debug(
      `opencode-sdk: failed to read auth.json: ${err instanceof Error ? err.message : String(err)}`,
    );

    return {};
  }
}

function hasStoredOpenCodeCredential(providerID: string): boolean {
  const authEntry = readOpenCodeAuthJson()[providerID];

  if (authEntry === undefined || authEntry === null) {
    return false;
  }

  if (typeof authEntry === 'string') {
    return authEntry.trim().length > 0;
  }

  if (typeof authEntry !== 'object' || Array.isArray(authEntry)) {
    return false;
  }

  return Object.keys(authEntry).length > 0;
}

function hasProviderEnvCredential(env: string[]): boolean {
  return env.some((name) => (process.env[name]?.trim() ?? '').length > 0);
}

async function startNativeOpenCodeAuth({
  directory,
  providerID,
  methodLabel,
}: StartNativeOpenCodeAuthProps): Promise<{
  url: string | null;
  code: string | null;
  instructions: string | null;
}> {
  return await new Promise((resolve, reject) => {
    const child = spawn(
      [
        'opencode',
        'auth',
        'login',
        '--provider',
        providerID,
        '--method',
        methodLabel,
      ],
      {
        cwd: directory,
        env: process.env,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );

    let output = '';
    let settled = false;
    const isHeadless = /headless/i.test(methodLabel);

    function settle(value: {
      url: string | null;
      code: string | null;
      instructions: string | null;
    }): void {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      child.unref();
      resolve(value);
    }

    function failAuth(error: Error): void {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      reject(error);
    }

    function parseOutput(): { url: string | null; code: string | null } {
      const text = stripAnsi(output);
      const urlMatch = text.match(/https?:\/\/\S+/);
      const codeMatch = text.match(/Enter code:\s*([A-Z0-9-]+)/i);

      return {
        url: urlMatch?.[0].replace(/[),.]+$/, '') ?? null,
        code: codeMatch?.[1] ?? null,
      };
    }

    function scan(textChunk: string): void {
      output += textChunk;
      const result = parseOutput();

      if (result.url && (!isHeadless || result.code)) {
        settle({
          ...result,
          instructions: result.code
            ? 'Open the authorization page, enter the one-time code, and complete sign-in. OpenCode will finish automatically.'
            : 'Complete authorization in your browser. OpenCode will finish automatically.',
        });
      }
    }

    async function consumeAuthStream(
      stream: ReadableStream<Uint8Array>,
    ): Promise<void> {
      const reader = stream.getReader();
      const decoder = new TextDecoder();

      try {
        while (true) {
          const { value, done } = await reader.read();

          if (done) {
            break;
          }

          if (!settled) {
            scan(decoder.decode(value, { stream: true }));
          }
        }
      } catch (err) {
        failAuth(err instanceof Error ? err : new Error(String(err)));
      } finally {
        reader.releaseLock();
      }
    }

    const timer = setTimeout(() => {
      const result = parseOutput();

      if (isHeadless && !result.code) {
        child.kill('SIGTERM');
        failAuth(new Error('opencode_auth_device_code_not_found'));

        return;
      }

      settle({
        ...result,
        instructions:
          'OpenCode native auth login was started. Complete the provider flow in the browser or terminal, then refresh this status.',
      });
    }, 8000);

    void consumeAuthStream(child.stdout);
    void consumeAuthStream(child.stderr);

    void child.exited.then((code) => {
      failAuth(new Error(`opencode_auth_login_failed:${code ?? 'unknown'}`));
    });
  });
}

export async function getOpencodeSetupAuthStatus(
  directory: string,
): Promise<OpencodeSetupAuthStatus> {
  const { client } = await getOrInitSdk();

  const [authResult, providersResult] = await Promise.all([
    client.provider.auth({ directory }),
    client.provider.list({ directory }),
  ]);

  const authData = (authResult.data ?? {}) as Record<string, unknown>;

  const providerData = providersResult.data as
    | {
        all?: Array<{
          id?: unknown;
          name?: unknown;
          source?: unknown;
          env?: unknown;
        }>;
      }
    | undefined;

  const providers = (providerData?.all ?? [])
    .map((provider) => {
      if (typeof provider.id !== 'string') {
        return null;
      }

      const env = Array.isArray(provider.env)
        ? provider.env.filter(
            (name): name is string => typeof name === 'string',
          )
        : [];

      return {
        id: provider.id,
        name: typeof provider.name === 'string' ? provider.name : provider.id,
        source:
          typeof provider.source === 'string' ? provider.source : 'unknown',
        env,
        configured:
          hasStoredOpenCodeCredential(provider.id) ||
          hasProviderEnvCredential(env),
        authMethods: coerceAuthMethods(authData[provider.id]),
      };
    })
    .filter((provider): provider is OpencodeSetupProvider => provider !== null)
    .filter(
      (provider) =>
        provider.authMethods.length > 0 ||
        provider.configured ||
        provider.env.length > 0,
    )
    .sort((a, b) => {
      if (a.id === 'opencode') {
        return -1;
      }

      if (b.id === 'opencode') {
        return 1;
      }

      return a.name.localeCompare(b.name);
    });

  return { ok: true, providers };
}

export async function authorizeOpencodeSetupProvider(props: {
  directory: string;
  providerID: string;
  methodIndex: number;
}): Promise<OpencodeSetupAuthorizeResult> {
  const { client } = await getOrInitSdk();

  const authResult = await client.provider.auth({ directory: props.directory });
  const authData = (authResult.data ?? {}) as Record<string, unknown>;

  const method = coerceAuthMethods(authData[props.providerID])[
    props.methodIndex
  ];

  if (!method || method.type === 'api') {
    throw new Error('opencode_authorize_failed:invalid_auth_method');
  }

  disposeOpencodeSdk();

  const nativeResult = await startNativeOpenCodeAuth({
    directory: props.directory,
    providerID: props.providerID,
    methodLabel: method.label,
  });

  return {
    ok: true,
    providerID: props.providerID,
    methodIndex: props.methodIndex,
    url: nativeResult.url,
    code: nativeResult.code,
    method: method.type,
    instructions: nativeResult.instructions,
  };
}

export function disposeAllOpencodeSdks(): void {
  for (const instance of readySourceServers) {
    instance.server.close();
  }

  readySourceServers.clear();

  for (const instance of sourceInstances.values()) {
    void instance.then((value) => value.server.close()).catch(() => {});
  }

  sourceInstances.clear();
  sourceRunCounts.clear();
  coreCanonicalRevisions.clear();

  disposeOpencodeSdk();

  for (const proc of [...activeServerProcesses]) {
    stopOpencodeServerProcess(proc);
  }
}

export function disposeOpencodeSdk(): void {
  lastResolvedModels.clear();

  if (sdkInitPromise) {
    void sdkInitPromise.then((value) => value.server.close()).catch(() => {});
  }

  if (!sdk) {
    sdkInitPromise = null;

    return;
  }

  try {
    sdk.server.close();
  } finally {
    sdk = null;
    sdkInitPromise = null;
  }
}

function modelToProviderAndId(modelStr: string): {
  providerID: string;
  modelID: string;
} {
  const slash = modelStr.indexOf('/');

  if (slash === -1) {
    return { providerID: 'opencode', modelID: modelStr };
  }

  return {
    providerID: modelStr.slice(0, slash),
    modelID: modelStr.slice(slash + 1),
  };
}

function coerceTokenTotal(tokens: unknown): number | null {
  if (!tokens || typeof tokens !== 'object') {
    return null;
  }

  const t = tokens as {
    total?: unknown;
    input?: unknown;
    output?: unknown;
    reasoning?: unknown;
    cache?: { read?: unknown; write?: unknown };
  };

  if (typeof t.total === 'number' && Number.isFinite(t.total)) {
    return t.total;
  }

  const parts = [t.input, t.output, t.reasoning, t.cache?.read, t.cache?.write];
  let total = 0;
  let found = false;

  for (const part of parts) {
    if (typeof part === 'number' && Number.isFinite(part)) {
      total += part;
      found = true;
    }
  }

  return found ? total : null;
}

function getMessageCreatedAt(message: unknown): number {
  if (!message || typeof message !== 'object') {
    return 0;
  }

  const time = (message as { time?: { created?: unknown } }).time;

  return typeof time?.created === 'number' ? time.created : 0;
}

type GetOpencodeSdkContextStatsProps = {
  sessionId: string;
  cwd: string;
  effectiveModel: string;
  estimateWhenMissing: boolean;
};

function estimateSessionTextTokens(messages: unknown[]): number | null {
  let textBytes = 0;
  let hasAssistantMessage = false;

  for (const entry of messages) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }

    const message = entry as { info?: unknown; parts?: unknown };

    const role =
      message.info && typeof message.info === 'object' && 'role' in message.info
        ? message.info.role
        : null;

    if (role === 'assistant') {
      hasAssistantMessage = true;
    }

    if (
      (role !== 'user' && role !== 'assistant') ||
      !Array.isArray(message.parts)
    ) {
      continue;
    }

    for (const part of message.parts) {
      if (
        part &&
        typeof part === 'object' &&
        'type' in part &&
        part.type === 'text' &&
        'text' in part &&
        typeof part.text === 'string'
      ) {
        textBytes += Buffer.byteLength(part.text, 'utf8');
      }
    }
  }

  return hasAssistantMessage && textBytes > 0 ? Math.ceil(textBytes / 4) : null;
}

type SummarizeOpencodeSdkSessionProps = {
  sessionId: string;
  cwd: string;
  effectiveModel: string;
  auto: boolean;
  onAgentStreamChunk: ((chunk: AgentStreamChunk) => void) | null;
  streamAbortSignal: AbortSignal | null;
};

function isSessionCompactedEvent(raw: unknown, sessionId: string): boolean {
  const rec = unwrapOpenCodeEventRecord(raw);

  if (!rec || rec.type !== 'session.compacted') {
    return false;
  }

  const properties = rec.properties;

  return (
    !!properties &&
    typeof properties === 'object' &&
    (properties as { sessionID?: unknown }).sessionID === sessionId
  );
}

export async function summarizeOpencodeSdkSession({
  sessionId,
  cwd,
  effectiveModel,
  auto,
  onAgentStreamChunk,
  streamAbortSignal,
}: SummarizeOpencodeSdkSessionProps): Promise<void> {
  const { client } = await getOrInitSdk();
  const model = modelToProviderAndId(effectiveModel);
  const logState = createOpencodeStreamLogState(sessionId);

  const sse = onAgentStreamChunk
    ? await client.event.subscribe({ directory: cwd })
    : null;

  const stream = sse?.stream ?? null;
  let stopConsumer = false;
  let streamCompleteResolved = false;
  let resolveStreamComplete: () => void = () => undefined;

  const streamComplete = new Promise<void>((resolve) => {
    resolveStreamComplete = () => {
      if (streamCompleteResolved) {
        return;
      }

      streamCompleteResolved = true;
      resolve();
    };
  });

  const pumpPromise = stream
    ? (async () => {
        try {
          for await (const evt of stream) {
            if (stopConsumer) {
              break;
            }

            const chunks = mapOpencodeSsePayloadToChunk(
              evt,
              sessionId,
              logState,
            );

            for (const chunk of chunks) {
              onAgentStreamChunk?.(chunk);
            }

            if (
              isSessionCompactedEvent(evt, sessionId) ||
              isOpenCodeSessionCompletionEvent(evt, sessionId)
            ) {
              resolveStreamComplete();
            }
          }
        } catch (err) {
          debug(`opencode-sdk summarize stream consumer: ${String(err)}`);
        }
      })()
    : Promise.resolve();

  onAgentStreamChunk?.({ kind: 'status', phase: 'started', message: null });

  try {
    const result = await client.session.summarize(
      {
        sessionID: sessionId,
        directory: cwd,
        providerID: model.providerID,
        modelID: model.modelID,
        auto,
      },
      {
        signal: streamAbortSignal ?? undefined,
      },
    );

    const err = sdkResultError(result);

    if (err) {
      throw new Error(errorMessage(err));
    }

    if (stream) {
      await Promise.race([streamComplete, sleep(750)]);
    }
  } finally {
    onAgentStreamChunk?.({ kind: 'status', phase: 'completed', message: null });
    stopConsumer = true;

    if (stream) {
      await stream.return(undefined).catch((err) => {
        debug(
          'opencode-sdk summarize stream: stream.return failed',
          String(err),
        );
      });
    }

    await pumpPromise;
  }
}

type ForkOpencodeSdkSessionProps = {
  sessionId: string;
  cwd: string;
  messageId: string | null;
};

async function findUnsettledTurnUserMessageId({
  client,
  sessionId,
  cwd,
}: {
  client: ReturnType<typeof createOpencodeClient>;
  sessionId: string;
  cwd: string;
}): Promise<string | null> {
  const statusResult = await client.session
    .status({ directory: cwd })
    .catch(() => null);

  const status = statusResult?.data
    ? (statusResult.data as Record<string, { type?: string }>)[sessionId]
    : undefined;

  if (!status || status.type === 'idle') {
    return null;
  }

  const messagesResult = await client.session
    .messages({
      sessionID: sessionId,
      directory: cwd,
      limit: 10,
    })
    .catch(() => null);

  if (
    !messagesResult ||
    messagesResult.error ||
    !Array.isArray(messagesResult.data)
  ) {
    return null;
  }

  const entries = messagesResult.data as Array<{
    info?: Record<string, unknown>;
  }>;

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const info = entries[index]?.info;

    if (
      info?.role === 'user' &&
      typeof info.id === 'string' &&
      info.id.length > 0
    ) {
      return info.id;
    }
  }

  return null;
}

export async function forkOpencodeSdkSession({
  sessionId,
  cwd,
  messageId,
}: ForkOpencodeSdkSessionProps): Promise<string> {
  const { client } = await getOrInitSdk();

  const cutoffMessageId =
    messageId ??
    (await findUnsettledTurnUserMessageId({ client, sessionId, cwd }));

  const result = await client.session.fork({
    sessionID: sessionId,
    directory: cwd,
    ...(cutoffMessageId ? { messageID: cutoffMessageId } : {}),
  });

  const err = sdkResultError(result);

  if (err) {
    throw new Error(`opencode-sdk session fork failed: ${errorMessage(err)}`);
  }

  const forked = result.data as { id?: string } | undefined;

  if (!forked?.id) {
    throw new Error('opencode-sdk session fork: no session id in response');
  }

  return forked.id;
}

export async function getOpencodeSdkContextStats({
  sessionId,
  cwd,
  effectiveModel,
  estimateWhenMissing,
}: GetOpencodeSdkContextStatsProps): Promise<OpencodeSdkContextStats | null> {
  const { client } = await getOrInitSdk();

  const messagesResult = await client.session.messages({
    sessionID: sessionId,
    directory: cwd,
    limit: 20,
  });

  if (messagesResult.error || !Array.isArray(messagesResult.data)) {
    return null;
  }

  const assistantMessages = messagesResult.data
    .map((entry) => (entry as { info?: unknown }).info)
    .filter(
      (info): info is { role: 'assistant'; tokens: unknown } =>
        !!info &&
        typeof info === 'object' &&
        (info as { role?: unknown }).role === 'assistant' &&
        'tokens' in info,
    )
    .map((info) => ({
      createdAt: getMessageCreatedAt(info),
      tokenTotal: coerceTokenTotal(info.tokens),
    }))
    .filter(
      (info): info is { createdAt: number; tokenTotal: number } =>
        info.tokenTotal !== null && info.tokenTotal > 0,
    )
    .sort((a, b) => b.createdAt - a.createdAt);

  const reportedTokens = assistantMessages.length
    ? assistantMessages[0].tokenTotal
    : null;

  const hasAssistantMessage = messagesResult.data.some(
    (entry) =>
      (entry as { info?: { role?: unknown } }).info?.role === 'assistant',
  );

  const latestTokens =
    reportedTokens ??
    (hasAssistantMessage
      ? estimateWhenMissing
        ? estimateSessionTextTokens(messagesResult.data)
        : null
      : 0);

  if (latestTokens === null) {
    return null;
  }

  const model = modelToProviderAndId(effectiveModel);
  const providersResult = await client.config.providers({ directory: cwd });

  const providersData = providersResult.data as
    | { providers?: Array<{ id?: string; models?: Record<string, unknown> }> }
    | undefined;

  const provider = providersData?.providers?.find(
    (p) => p.id === model.providerID,
  );

  const configuredModel = provider?.models?.[model.modelID] as
    { limit?: { context?: unknown } } | undefined;

  const rawContextLimit = configuredModel?.limit?.context;

  const contextLimit =
    typeof rawContextLimit === 'number' && Number.isFinite(rawContextLimit)
      ? rawContextLimit
      : null;

  return {
    tokensTotal: latestTokens,
    contextLimit,
    contextPercent:
      latestTokens === 0
        ? 0
        : contextLimit && contextLimit > 0
          ? Math.min(100, (latestTokens / contextLimit) * 100)
          : null,
    estimated: hasAssistantMessage && reportedTokens === null,
  };
}

type ParsePromptSdkResultProps = {
  result: {
    error?: unknown;
    data?: unknown;
    response?: Response;
  };
  sessionId: string;
  effectiveModel: string;
};

type PromptSdkResult = ParsePromptSdkResultProps['result'];

function unwrapPromptData(
  result: PromptSdkResult,
): Record<string, unknown> | null {
  const rawData = result.data as Record<string, unknown> | undefined;

  if (!rawData) {
    return null;
  }

  return rawData && typeof rawData.data === 'object' && rawData.data !== null
    ? (rawData.data as Record<string, unknown>)
    : rawData;
}

function getPromptUserMessageId(result: PromptSdkResult): string | null {
  const data = unwrapPromptData(result);
  const info = data?.info;

  if (!info || typeof info !== 'object') {
    return null;
  }

  const parentID = (info as { parentID?: unknown }).parentID;

  return typeof parentID === 'string' && parentID.length > 0 ? parentID : null;
}

function coerceDiffFiles(value: unknown): AgentFileDiff[] {
  return Array.isArray(value)
    ? value
        .map(coerceFileDiff)
        .filter((file): file is AgentFileDiff => file !== null)
    : [];
}

function getPatchPartMessageId(raw: unknown, sessionId: string): string | null {
  const rec = unwrapOpenCodeEventRecord(raw);

  if (!rec || rec.type !== 'message.part.updated') {
    return null;
  }

  const properties = rec.properties;

  if (!properties || typeof properties !== 'object') {
    return null;
  }

  const p = properties as Record<string, unknown>;

  if (p.sessionID !== sessionId) {
    return null;
  }

  const part = p.part;

  if (!part || typeof part !== 'object') {
    return null;
  }

  const patchPart = part as Record<string, unknown>;

  if (patchPart.type !== 'patch') {
    return null;
  }

  const messageId = patchPart.messageID;

  return typeof messageId === 'string' && messageId.length > 0
    ? messageId
    : null;
}

function latestAssistantMessage(
  value: unknown,
): Record<string, unknown> | null {
  if (!Array.isArray(value)) {
    return null;
  }

  let latest: Record<string, unknown> | null = null;
  let latestCreated = -1;

  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue;
    }

    const rec = item as Record<string, unknown>;
    const info = rec.info;

    if (!info || typeof info !== 'object') {
      continue;
    }

    const message = info as Record<string, unknown>;

    if (message.role !== 'assistant') {
      continue;
    }

    const time = message.time;

    const created =
      time && typeof time === 'object'
        ? (time as { created?: unknown }).created
        : null;

    const createdNumber = typeof created === 'number' ? created : 0;

    if (createdNumber >= latestCreated) {
      latest = rec;
      latestCreated = createdNumber;
    }
  }

  return latest;
}

function getAssistantMessageCreatedAt(
  message: Record<string, unknown> | null,
): number {
  if (!message) {
    return -1;
  }

  const info = message.info;

  if (!info || typeof info !== 'object') {
    return -1;
  }

  const time = (info as { time?: unknown }).time;

  const created =
    time && typeof time === 'object'
      ? (time as { created?: unknown }).created
      : null;

  return typeof created === 'number' && Number.isFinite(created) ? created : -1;
}

function isAssistantMessageSettled(
  message: Record<string, unknown> | null,
): boolean {
  if (!message) {
    return false;
  }

  const info = message.info;

  if (!info || typeof info !== 'object') {
    return false;
  }

  const rec = info as Record<string, unknown>;

  if (rec.error != null) {
    return true;
  }

  const time = rec.time;

  if (time && typeof time === 'object') {
    const completed = (time as { completed?: unknown }).completed;

    if (typeof completed === 'number' && Number.isFinite(completed)) {
      return true;
    }
  }

  return false;
}

function partsFromV2PromptData(data: {
  parts?: unknown[];
  output?: string;
  content?: string;
  text?: string;
  info?: {
    cost?: number;
    tokens?: { input: number; output: number };
    error?: unknown;
    structured_output?: unknown;
  };
}): OutputSegment[] {
  const outputs = segmentsToOutputs(parseOpenCodeMessage(data));

  if (outputs.length === 1 && outputs[0].value === '(no output)') {
    const fallback =
      (typeof data.output === 'string' &&
        data.output.length > 0 &&
        data.output) ||
      (typeof data.content === 'string' &&
        data.content.length > 0 &&
        data.content) ||
      (typeof data.text === 'string' && data.text.length > 0 && data.text) ||
      (data.info?.structured_output != null
        ? typeof data.info.structured_output === 'string'
          ? data.info.structured_output
          : JSON.stringify(data.info.structured_output)
        : null);

    return fallback
      ? [{ type: 'text', value: fallback }]
      : [{ type: 'text', value: '(no output)' }];
  }

  return outputs;
}

function parsePromptSdkResult({
  result,
  sessionId,
  effectiveModel,
}: ParsePromptSdkResultProps): AgentRunResult {
  const res = result.response as Response | undefined;

  if (res) {
    debug('opencode-sdk session.prompt response', {
      status: res.status,
      statusText: res.statusText,
      contentType: res.headers?.get?.('content-type') ?? null,
      ok: res.ok,
    });
  }

  if (result.error) {
    const err = result.error as
      { data?: { message?: string }; statusCode?: number } | undefined;

    debug('opencode-sdk prompt error:', {
      statusCode: err?.statusCode,
      data: err?.data,
      raw: result.error,
    });

    const output = err?.data?.message ?? String(result.error);
    const statusCode = err?.statusCode;

    return {
      type: 'error',
      output,
      sessionId,
      statusCode,
    } satisfies AgentErrorResult;
  }

  const data = unwrapPromptData(result) as
    | {
        info?: {
          cost?: number;
          tokens?: { input: number; output: number };
          error?: unknown;
          structured_output?: unknown;
        };
        parts?: unknown[];
        output?: string;
        content?: string;
        text?: string;
      }
    | undefined;

  if (!data) {
    debug(
      'opencode-sdk prompt: result.data missing, raw result:',
      JSON.stringify(result),
    );

    return {
      type: 'success',
      outputs: [{ type: 'text', value: '(no output)' }],
      sessionId,
      model: effectiveModel,
    };
  }

  const outputs = partsFromV2PromptData(data);

  if (outputs.length === 1 && outputs[0].type === 'text') {
    const only = outputs[0].value;

    if (only === '(no output)') {
      debug('opencode-sdk prompt: no text in parts', {
        responseStatus: res?.status ?? null,
        partsLength: data.parts?.length ?? 0,
        parts: data.parts,
        info: data.info,
        dataKeys: Object.keys(data),
        dataSample: JSON.stringify(data).slice(0, 500),
      });
    }
  }

  const info = data.info;

  if (info?.error != null) {
    const output = extractSessionErrorMessage(info.error);

    debug('opencode-sdk prompt info error', {
      sessionId,
      error: info.error,
      output,
    });

    return {
      type: 'error',
      output,
      sessionId,
    } satisfies AgentErrorResult;
  }

  const tokens = info?.tokens
    ? {
        input: info.tokens.input ?? 0,
        output: info.tokens.output ?? 0,
        total: (info.tokens.input ?? 0) + (info.tokens.output ?? 0),
      }
    : undefined;

  const cost = info?.cost;

  return {
    type: 'success',
    outputs,
    sessionId,
    model: effectiveModel,
    tokens,
    cost,
  } satisfies AgentSuccessResult;
}

type CreateOpencodeSDKBackendProps = {
  dmBotRoot: string;
};

export function createOpencodeSDKBackend({
  dmBotRoot,
}: CreateOpencodeSDKBackendProps): AgentBackend {
  const backend: AgentBackend = {
    name: 'opencode',

    async createSession(cwd: string): Promise<string> {
      const { client } = await getOrInitSdk();

      const result = await client.session.create({
        directory: cwd,
      });

      if (result.error) {
        const msg =
          typeof result.error === 'object' &&
          result.error !== null &&
          'data' in result.error
            ? String(
                (result.error as { data?: { message?: string } }).data
                  ?.message ?? result.error,
              )
            : String(result.error);

        throw new Error(`opencode-sdk session create failed: ${msg}`);
      }

      const session = result.data as { id: string };

      if (!session?.id) {
        throw new Error(
          'opencode-sdk session create: no session id in response',
        );
      }

      return session.id;
    },

    async runMessage(props: RunMessageProps): Promise<AgentRunResult> {
      const {
        sessionId,
        content,
        cwd,
        context,
        modelOverride,
        onAgentStreamChunk,
        streamAbortSignal,
      } = props;

      const runContent = buildAgentRuntimeContent({ context, content });

      const { client } = await getOrInitSdk();

      const workspaceModels = modelOverride
        ? null
        : await getOpencodeWorkspaceModels(cwd);

      const effectiveModel =
        modelOverride ??
        workspaceModels?.configuredModel ??
        workspaceModels?.defaultModel;

      if (!effectiveModel) {
        throw new Error('No model is available in the OpenCode workspace.');
      }

      const model = modelToProviderAndId(effectiveModel);

      if (modelOverride) {
        debug(
          `opencode-sdk: runMessage using model override: ${modelOverride}`,
        );
      }

      const promptParams = {
        sessionID: sessionId,
        directory: cwd,
        parts: [{ type: 'text' as const, text: runContent }],
        model,
        ...(props.tools ? { tools: props.tools } : {}),
      };

      debug(
        'opencode-sdk session.prompt input',
        JSON.stringify(promptParams, null, 2),
      );

      const useEventStream =
        onAgentStreamChunk !== null && streamAbortSignal !== null;

      if (!useEventStream) {
        let result: Awaited<ReturnType<typeof client.session.prompt>>;

        const permissions = trackOpenCodePermissions({
          client,
          sessionId,
          cwd,
        });

        try {
          result = await client.session.prompt(promptParams);
        } catch (err) {
          logSdkCallError({
            operation: 'session.prompt',
            sessionId,
            err,
          });

          throw err;
        } finally {
          permissions.stop();
        }

        debug(
          'opencode-sdk session.prompt result',
          JSON.stringify(result, null, 2),
        );

        return parsePromptSdkResult({
          result,
          sessionId,
          effectiveModel,
        });
      }

      if (streamAbortSignal.aborted) {
        return {
          type: 'error',
          output: 'Request aborted',
          sessionId,
        } satisfies AgentErrorResult;
      }

      const logState = createOpencodeStreamLogState(sessionId);
      const streamMetrics = createStreamDebugMetrics('opencode', sessionId);
      let diffEmitted = false;
      const diffSignatures = new Set<string>();
      const patchDiffMessageIds = new Set<string>();
      let streamErrorMessage: string | null = null;
      let sessionObservedActive = false;
      let promptStartedAt = 0;
      let resolveStreamComplete: () => void = () => {};

      const streamComplete = new Promise<void>((resolve) => {
        resolveStreamComplete = resolve;
      });

      const emitStreamChunk = (chunk: AgentStreamChunk): void => {
        if (
          (chunk.kind === 'status' && chunk.phase === 'started') ||
          chunk.kind === 'summary' ||
          chunk.kind === 'text_delta' ||
          chunk.kind === 'reasoning_delta' ||
          chunk.kind === 'tool' ||
          chunk.kind === 'question'
        ) {
          sessionObservedActive = true;
        }

        if (chunk.kind === 'diff') {
          const signature = diffSignature(chunk.files);

          if (diffSignatures.has(signature)) {
            debug('opencode-sdk stream: duplicate diff ignored', {
              sessionId,
              files: chunk.files.length,
            });

            return;
          }

          diffSignatures.add(signature);
          diffEmitted = true;
        }

        if (chunk.kind === 'error') {
          if (streamErrorMessage !== null) {
            return;
          }

          streamErrorMessage = chunk.message;
          resolveStreamComplete();
        }

        recordStreamDebugChunk(
          streamMetrics,
          chunk.kind === 'text_delta' ? chunk.text : null,
        );

        onAgentStreamChunk(chunk);
      };

      const fetchAndEmitDiff = (messageID: string | null, reason: string) => {
        void (async () => {
          debug('opencode-sdk stream: fetching diff', {
            sessionId,
            messageID,
            reason,
          });

          const diffResult = await client.session.diff({
            sessionID: sessionId,
            directory: cwd,
            messageID: messageID ?? undefined,
          });

          const files = diffResult.error
            ? []
            : coerceDiffFiles(diffResult.data);

          if (files.length > 0) {
            emitStreamChunk({ kind: 'diff', files });

            return;
          }

          debug('opencode-sdk stream: diff fetch returned no files', {
            sessionId,
            messageID,
            reason,
            error: diffResult.error,
          });
        })().catch((err) => {
          debug('opencode-sdk stream: diff fetch failed', {
            sessionId,
            messageID,
            reason,
            error: String(err),
          });
        });
      };

      const sse = await client.global.event();
      const permissions = trackOpenCodePermissions({ client, sessionId, cwd });

      const stream = sse.stream;
      let stopConsumer = false;
      let promptAccepted = false;
      let externalAbortPromise: Promise<void> | null = null;

      const onExternalAbort = (): void => {
        permissions.stop();

        debug('opencode-sdk stream: external abort received', {
          sessionId,
          stopConsumer,
        });

        stopConsumer = true;
        resolveStreamComplete();

        externalAbortPromise = (async () => {
          await client.session
            .abort({
              sessionID: sessionId,
              directory: cwd,
            })
            .catch((err) => {
              debug(
                'opencode-sdk stream: session.abort after external abort failed',
                String(err),
              );
            });

          await waitForSessionIdleAfterAbort({
            client,
            sessionId,
            directory: cwd,
          });

          await stream.return(undefined).catch((err) => {
            debug(
              'opencode-sdk stream: stream.return during external abort failed',
              String(err),
            );
          });
        })();

        // The prompt request may still be unwinding before it awaits this
        // promise. Preserve its rejection without an unhandled-rejection gap.
        void externalAbortPromise.catch(() => undefined);
      };

      streamAbortSignal.addEventListener('abort', onExternalAbort, {
        once: true,
      });

      const pollUntilSessionIdle = async (): Promise<void> => {
        while (!stopConsumer && !streamAbortSignal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 1000));

          if (!promptAccepted) {
            continue;
          }

          const statusResult = await client.session.status({ directory: cwd });

          if (statusResult.error || !statusResult.data) {
            continue;
          }

          const status = (
            statusResult.data as Record<string, { type?: string }>
          )[sessionId];

          if (status && status.type !== 'idle') {
            sessionObservedActive = true;

            continue;
          }

          if (sessionObservedActive) {
            resolveStreamComplete();

            return;
          }

          const messagesResult = await client.session
            .messages({
              sessionID: sessionId,
              directory: cwd,
              limit: 5,
            })
            .catch(() => null);

          if (!messagesResult || messagesResult.error) {
            continue;
          }

          const latest = latestAssistantMessage(messagesResult.data);

          if (
            latest &&
            getAssistantMessageCreatedAt(latest) >= promptStartedAt &&
            isAssistantMessageSettled(latest)
          ) {
            resolveStreamComplete();

            return;
          }
        }
      };

      const pump = async (): Promise<void> => {
        try {
          for await (const evt of stream) {
            if (stopConsumer || streamAbortSignal.aborted) {
              break;
            }

            if (permissions.handleEvent(evt)) {
              continue;
            }

            const questionRequest = parseQuestionAskedEvent(evt, sessionId);

            if (questionRequest) {
              debug('opencode-sdk stream: handling question.asked', {
                sessionId,
                requestId: questionRequest.id,
                questions: questionRequest.questions.length,
              });

              emitStreamChunk({
                kind: 'question',
                requestId: questionRequest.id,
                sessionId,
                prompt: buildQuestionPrompt(questionRequest),
              });

              continue;
            }

            const closedQuestionId = parseClosedQuestionId(evt, sessionId);

            if (closedQuestionId) {
              emitStreamChunk({
                kind: 'question_closed',
                requestId: closedQuestionId,
              });

              continue;
            }

            const chunks = mapOpencodeSsePayloadToChunk(
              evt,
              sessionId,
              logState,
            );

            if (logState.parseState.assistantMessageIds.size > 0) {
              sessionObservedActive = true;
            }

            if (chunks.length > 0) {
              for (const chunk of chunks) {
                emitStreamChunk(chunk);
              }

              if (isOpenCodeSessionCompletionEvent(evt, sessionId)) {
                resolveStreamComplete();
              }

              continue;
            }

            const patchMessageId = getPatchPartMessageId(evt, sessionId);

            if (patchMessageId && !patchDiffMessageIds.has(patchMessageId)) {
              patchDiffMessageIds.add(patchMessageId);

              debug('opencode-sdk stream: patch part observed', {
                sessionId,
                patchMessageId,
              });
            }
          }
        } catch (err) {
          debug(`opencode-sdk stream consumer: ${String(err)}`);
        }
      };

      const pumpPromise = pump();
      const pollPromise = pollUntilSessionIdle();

      let promptResult: Awaited<
        ReturnType<typeof client.session.prompt>
      > | null = null;

      try {
        let promptAsyncResult: Awaited<
          ReturnType<typeof client.session.promptAsync>
        >;

        if (streamAbortSignal.aborted) {
          return {
            type: 'error',
            output: 'Request aborted',
            sessionId,
          } satisfies AgentErrorResult;
        }

        try {
          promptStartedAt = Date.now();
          promptAsyncResult = await client.session.promptAsync(promptParams);
        } catch (err) {
          logSdkCallError({
            operation: 'session.promptAsync',
            sessionId,
            err,
          });

          throw err;
        }

        const promptAsyncError = sdkResultError(promptAsyncResult);

        if (promptAsyncError) {
          log.warn(
            `OpenCode SDK promptAsync returned error for session ${sessionId}: ${String(promptAsyncError)}`,
          );

          return {
            type: 'error',
            output: String(promptAsyncError),
            sessionId,
          } satisfies AgentErrorResult;
        }

        promptAccepted = true;

        log.info(`OpenCode SDK stream waiting for completion: ${sessionId}`);
        await streamComplete;
        log.info(`OpenCode SDK stream completed: ${sessionId}`);

        debug('opencode-sdk stream completion state', {
          sessionId,
          aborted: streamAbortSignal.aborted,
          stopConsumer,
          streamErrorMessage,
        });

        if (streamAbortSignal.aborted) {
          await externalAbortPromise;

          return {
            type: 'error',
            output: 'Request aborted',
            sessionId,
          } satisfies AgentErrorResult;
        }

        if (streamErrorMessage) {
          log.warn(
            `OpenCode SDK stream error for session ${sessionId}: ${streamErrorMessage}`,
          );

          return {
            type: 'error',
            output: streamErrorMessage,
            sessionId,
          } satisfies AgentErrorResult;
        }

        let messagesResult: Awaited<
          ReturnType<typeof client.session.messages>
        > | null = null;

        let messagesError: unknown = null;
        let latest: Record<string, unknown> | null = null;

        for (let attempt = 0; attempt < 10; attempt += 1) {
          try {
            if (attempt === 0) {
              log.info(`OpenCode SDK fetching final messages: ${sessionId}`);
            }

            messagesResult = await client.session.messages({
              sessionID: sessionId,
              directory: cwd,
              limit: 10,
            });

            if (attempt === 0) {
              log.info(`OpenCode SDK final messages returned: ${sessionId}`);
            }
          } catch (err) {
            logSdkCallError({
              operation: 'session.messages',
              sessionId,
              err,
            });

            throw err;
          }

          messagesError = sdkResultError(messagesResult);

          if (messagesError) {
            log.warn(
              `OpenCode SDK messages returned error for session ${sessionId}: ${String(messagesError)}`,
            );

            break;
          }

          latest = latestAssistantMessage(messagesResult.data);

          if (
            streamErrorMessage !== null ||
            streamAbortSignal.aborted ||
            (latest &&
              getAssistantMessageCreatedAt(latest) >= promptStartedAt &&
              isAssistantMessageSettled(latest))
          ) {
            break;
          }

          await sleep(100);
        }

        if (streamAbortSignal.aborted) {
          await externalAbortPromise;

          return {
            type: 'error',
            output: 'Request aborted',
            sessionId,
          } satisfies AgentErrorResult;
        }

        if (streamErrorMessage) {
          log.warn(
            `OpenCode SDK stream error for session ${sessionId}: ${streamErrorMessage}`,
          );

          return {
            type: 'error',
            output: streamErrorMessage,
            sessionId,
          } satisfies AgentErrorResult;
        }

        log.info(
          `OpenCode SDK latest assistant message ${latest ? 'found' : 'missing'}: ${sessionId}`,
        );

        promptResult = {
          data: latest ?? undefined,
          error: messagesError ?? undefined,
          response: messagesResult?.response,
        } as Awaited<ReturnType<typeof client.session.prompt>>;
      } finally {
        permissions.stop();
        stopConsumer = true;
        resolveStreamComplete();
        streamAbortSignal.removeEventListener('abort', onExternalAbort);

        try {
          await stream.return(undefined);
        } catch (err) {
          debug(
            'opencode-sdk stream: stream.return in finally failed',
            String(err),
          );
        }

        await pumpPromise.catch((err) => {
          debug('opencode-sdk stream: pump promise rejected', String(err));
        });

        await pollPromise.catch((err) => {
          debug('opencode-sdk stream: status poll rejected', String(err));
        });

        logStreamDebugSummary(streamMetrics);
      }

      if (!promptResult) {
        return {
          type: 'success',
          outputs: [{ type: 'text', value: '(no output)' }],
          sessionId,
          model: effectiveModel,
        } satisfies AgentSuccessResult;
      }

      if (!diffEmitted) {
        fetchAndEmitDiff(
          getPromptUserMessageId(promptResult),
          'prompt-complete',
        );
      }

      debug(
        'opencode-sdk session.prompt result',
        JSON.stringify(promptResult, null, 2),
      );

      log.info(`OpenCode SDK parsing final prompt result: ${sessionId}`);

      const parsedResult = parsePromptSdkResult({
        result: promptResult,
        sessionId,
        effectiveModel,
      });

      log.info(`OpenCode SDK parsed final prompt result: ${sessionId}`);

      return parsedResult;
    },

    async runChatCompletion(props) {
      const sessionId = await backend.createSession(props.cwd);

      try {
        const result = await backend.runMessage({
          sessionId,
          content: serializeChatCompletionMessages(props.messages),
          cwd: props.cwd,
          context: null,
          tools: { '*': false },
          modelOverride: props.model,
          onAgentStreamChunk: (chunk) => {
            if (chunk.kind === 'text_delta') {
              props.onChunk({ type: 'text_delta', content: chunk.text });
            } else if (chunk.kind === 'reasoning_delta') {
              props.onChunk({
                type: 'reasoning_delta',
                content: chunk.text,
              });
            }
          },
          streamAbortSignal: props.abortSignal,
        });

        if (result.type === 'error') {
          throw new Error(result.output);
        }

        return {
          outputs: result.outputs,
          model: result.model ?? props.model,
          tokens: result.tokens ?? null,
        };
      } finally {
        const { client } = await getOrInitSdk();

        await client.session
          .delete({ sessionID: sessionId, directory: props.cwd })
          .catch((err) => {
            debug(
              `opencode-sdk: failed to delete inference session ${sessionId}: ${String(err)}`,
            );
          });
      }
    },

    async availableModels(): Promise<string[]> {
      return (await getOpencodeWorkspaceModels(dmBotRoot)).models;
    },
  };

  return backend;
}
