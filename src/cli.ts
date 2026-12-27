#!/usr/bin/env bun
// src/cli.ts — local CLI runner for plugin tool calls

import { appendFileSync, mkdirSync } from 'fs';
import { join } from 'path';

import { z } from 'zod';

import type { CliPluginEntry } from '../generated/cli-registry';

import type { PluginAgentService } from './core/plugin';
import { setInfoLogsEnabled } from './logger';
import { dmBotRoot, getParentWorkspaceRoot } from './paths';

type CliArgs = {
  alias: string | null;
  toolName: string | null;
  rawArgsJson: string | null;
};

const SessionRenameCliArgsSchema = z.strictObject({
  sessionId: z.string().min(1),
  title: z.string().trim().min(1).max(120),
  mode: z.enum(['auto', 'manual']),
});

type CliLogEntry = {
  ts: string;
  alias: string | null;
  toolName: string | null;
  stage: string;
  duration_ms?: number;
  ok?: boolean;
  details?: Record<string, unknown>;
};

function getCliLogPath(): string {
  return (
    process.env.DM_BOT_CLI_LOG_PATH ||
    join(dmBotRoot, '.logs', 'plugin-cli.jsonl')
  );
}

function writeCliLog(entry: CliLogEntry): void {
  if (process.env.DM_BOT_CLI_LOG !== '1') {
    return;
  }

  const logPath = getCliLogPath();

  mkdirSync(join(logPath, '..'), { recursive: true });
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

function previewValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.length > 500 ? `${value.slice(0, 500)}...` : value;
  }

  return value;
}

function parseArgs(argv: string[]): CliArgs {
  const alias = argv[0] ?? null;
  const toolName = argv[1] ?? null;
  const rawArgsJson = argv[2] ?? null;

  return { alias, toolName, rawArgsJson };
}

function printHelp(cliRegistry: CliPluginEntry[]): void {
  console.log('Usage: bun src/cli.ts <alias> <toolName> <rawArgsJson>');

  console.log(
    'Session title: bun src/cli.ts session rename \'{"sessionId":"...","title":"...","mode":"auto"}\'',
  );

  console.log('');
  console.log('Aliases:');

  for (const entry of cliRegistry) {
    console.log(`- ${entry.alias}: ${entry.toolNames.join(', ')}`);
  }

  console.log('');
  console.log('Examples:');
  console.log(`- bun src/cli.ts todo list '{}'`);

  console.log(
    `- bun src/cli.ts todo create '{"input":{"todo":"Test","parent_id":null,"description":null,"tags":null},"original_prompt":"add a todo"}'`,
  );

  console.log('');

  console.log(
    'Note: rawArgsJson should omit `type`. The CLI injects `type` from <toolName>.',
  );
}

async function printPluginSchema(entry: CliPluginEntry): Promise<void> {
  const aiDefinition = await entry.loadAiDefinition();

  if (!aiDefinition) {
    console.error(`Plugin ${entry.alias} does not export aiDefinition`);
    process.exit(1);
  }

  console.log(
    JSON.stringify(
      z.toJSONSchema(aiDefinition.toolCallSchema as z.ZodType),
      null,
      2,
    ),
  );
}

let disposeOpencodeSdks: (() => void) | null = null;

type WrapLazyCliAgentProps = {
  agent: PluginAgentService;
  ensureOpencodeReady: () => Promise<void>;
};

function wrapLazyCliAgent({
  agent,
  ensureOpencodeReady,
}: WrapLazyCliAgentProps): PluginAgentService {
  return {
    async run(props) {
      await ensureOpencodeReady();

      return agent.run(props);
    },
    async completeText(props) {
      await ensureOpencodeReady();

      return agent.completeText(props);
    },
    getDefaults() {
      return agent.getDefaults();
    },
    getEffectiveModel(props) {
      return agent.getEffectiveModel(props);
    },
    async getAvailableModels(props) {
      await ensureOpencodeReady();

      return agent.getAvailableModels(props);
    },
    async getAvailableModelSources(props) {
      await ensureOpencodeReady();

      return agent.getAvailableModelSources?.(props) ?? [];
    },
  };
}

function safeJsonParse(
  raw: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (err) {
    const rawPreview = raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;

    return {
      ok: false,
      error:
        (err instanceof Error ? err.message : String(err)) +
        ` (raw: ${rawPreview})`,
    };
  }
}

async function main(): Promise<void> {
  // Tool stdout is the result payload; initialization info would corrupt JSON.
  setInfoLogsEnabled(false);
  const startedAt = Date.now();
  const argv = process.argv.slice(2);
  const { alias, toolName, rawArgsJson } = parseArgs(argv);

  const cliRegistry =
    alias === 'session'
      ? []
      : (await import('../generated/cli-registry')).cliRegistry;

  writeCliLog({
    ts: new Date().toISOString(),
    alias,
    toolName,
    stage: 'start',
    details: { argv },
  });

  if (!alias) {
    printHelp(cliRegistry);

    return;
  }

  if (alias === 'session') {
    if (toolName !== 'rename') {
      console.log(
        JSON.stringify(z.toJSONSchema(SessionRenameCliArgsSchema), null, 2),
      );

      return;
    }

    const raw = safeJsonParse(rawArgsJson ?? '{}');

    if (!raw.ok) {
      throw new Error(`Failed to parse JSON args: ${raw.error}`);
    }

    const parsed = SessionRenameCliArgsSchema.parse(raw.value);

    const [
      { openCoreDb },
      { getAppWeaverSessionWorkspace, renameAppWeaverSession },
    ] = await Promise.all([import('./db'), import('./session')]);

    const db = openCoreDb();

    try {
      const workspace = getAppWeaverSessionWorkspace(db, parsed.sessionId);

      const result = renameAppWeaverSession({
        db,
        sessionId: parsed.sessionId,
        workspace,
        title: parsed.title,
        mode: parsed.mode,
      });

      console.log(JSON.stringify({ sessionId: parsed.sessionId, ...result }));
    } finally {
      db.close();
    }

    return;
  }

  const entry = cliRegistry.find((e) => e.alias === alias);

  if (!entry) {
    console.error(`Unknown alias: ${alias}`);
    process.exit(1);
  }

  if (!toolName) {
    await printPluginSchema(entry);

    return;
  }

  const rawArgs = rawArgsJson
    ? safeJsonParse(rawArgsJson)
    : { ok: true as const, value: {} as unknown };

  if (!rawArgs.ok) {
    console.error(`Failed to parse JSON args: ${rawArgs.error}`);
    process.exit(1);
  }

  const valueObj =
    typeof rawArgs.value === 'object' && rawArgs.value !== null
      ? (rawArgs.value as Record<string, unknown>)
      : {};

  // The CLI always injects `type` from <toolName>. If the user includes
  // a `type` field in raw JSON, it is ignored. An optional top-level
  // `sessionId` string identifies the calling AppWeaver session for
  // plugins that scope behavior per session; it is not part of tool input.
  const { type: _ignoredUserType, sessionId: rawSessionId, ...rest } = valueObj;

  const sessionId =
    typeof rawSessionId === 'string' && rawSessionId.trim()
      ? rawSessionId.trim()
      : null;

  const candidate = { ...rest, type: toolName };
  const aiDefinition = await entry.loadAiDefinition();

  if (!aiDefinition) {
    console.error(`Plugin ${alias} does not export aiDefinition`);
    process.exit(1);
  }

  const parsed = aiDefinition.toolCallSchema.safeParse(candidate);

  if (!parsed.success) {
    console.error('Validation error:');

    for (const issue of parsed.error.issues) {
      const path = issue.path.length ? issue.path.join('.') : '(root)';
      console.error(`- ${path}: ${issue.message}`);
    }

    process.exit(1);
  }

  const [
    { SimplePool },
    { capabilityRegistry },
    { registerCoreModelSource },
    { createNotificationPublisher },
    { createPluginAgentService },
    { getDmCommandPrefix, getWorkspaceTarget, getWotScore, openCoreDb },
    { loadBotConfig },
    { registerCoreInferenceEndpoints },
    { configureOpencodeRuntimeController, opencodeRuntimeController },
    { flushPendingFragmentInvalidations },
  ] = await Promise.all([
    import('nostr-tools/pool'),
    import('./core/capabilities/registry'),
    import('./core/model-source'),
    import('./core/notifications'),
    import('./core/plugin-agent'),
    import('./db'),
    import('./env'),
    import('./inference/core-provider'),
    import('./backends/opencode-runtime-controller'),
    import('./web/internal-pubsub-client'),
  ]);

  const db = aiDefinition.openDb();
  const coreDb = openCoreDb();
  const parentOfBotRoot = getParentWorkspaceRoot();

  let opencodeReadyPromise: Promise<void> | null = null;

  const ensureOpencodeReady = (): Promise<void> => {
    opencodeReadyPromise ??= (async () => {
      const [
        { initializeManagedOpencodeConfigs },
        { ensureOpencodeParentWorkspaceAssets },
        { disposeAllOpencodeSdks },
      ] = await Promise.all([
        import('./backends/opencode-managed-config'),
        import('./workspace-assets'),
        import('./backends/opencode-sdk'),
      ]);

      disposeOpencodeSdks = disposeAllOpencodeSdks;

      await initializeManagedOpencodeConfigs({
        appweaverRoot: dmBotRoot,
        parentRoot: parentOfBotRoot,
      });

      ensureOpencodeParentWorkspaceAssets({
        workspace: getWorkspaceTarget(coreDb),
        dmBotRoot,
        parentOfBotRoot,
      });
    })();

    return opencodeReadyPromise;
  };

  configureOpencodeRuntimeController({
    appweaver: dmBotRoot,
    parent: parentOfBotRoot,
  });

  opencodeRuntimeController.setBeforePrepare(ensureOpencodeReady);
  registerCoreModelSource({ db: coreDb, dmBotRoot, parentOfBotRoot });
  registerCoreInferenceEndpoints({ db: coreDb, dmBotRoot, parentOfBotRoot });
  capabilityRegistry.finalize();
  const config = loadBotConfig();
  const pool = new SimplePool();

  try {
    writeCliLog({
      ts: new Date().toISOString(),
      alias,
      toolName,
      stage: 'executeTool:start',
      details: {
        call: parsed.data,
        masterPubkey: config.masterPubkey,
      },
    });

    const prefix = getDmCommandPrefix(coreDb);

    const agent = wrapLazyCliAgent({
      agent: createPluginAgentService({
        db: coreDb,
        dmBotRoot,
        parentOfBotRoot,
        attachUrl: process.env.BOT_OPENCODE_SERVE_URL ?? null,
      }),
      ensureOpencodeReady,
    });

    const flushInvalidations = () =>
      flushPendingFragmentInvalidations({
        botKeyHex: config.botKeyHex,
        timeoutMs: 1000,
      });

    const result = await aiDefinition.executeTool({
      alias,
      prefix,
      call: parsed.data,
      db,
      agent,
      pool,
      masterPubkey: config.masterPubkey,
      getWotScore: (pubkey: string, rootPubkey = config.masterPubkey) =>
        getWotScore(coreDb, pubkey, rootPubkey),
      sessionId,
      notifications: createNotificationPublisher({
        db: coreDb,
        recipient: config.masterPubkey,
        source: alias,
        flush: flushInvalidations,
      }),
    });

    // Forward fragment invalidations queued during the tool call to the
    // bot web server (best-effort; never fails the tool call).
    await flushInvalidations();

    if (alias === 'bm' && toolName === 'published_search') {
      writeCliLog({
        ts: new Date().toISOString(),
        alias,
        toolName,
        stage: 'published_search:note',
        details: {
          note: 'See plugin output/logging for per-search debug if instrumented there.',
        },
      });
    }

    writeCliLog({
      ts: new Date().toISOString(),
      alias,
      toolName,
      stage: 'executeTool:finish',
      ok: true,
      duration_ms: Date.now() - startedAt,
      details: {
        output_preview: previewValue(result),
      },
    });

    console.log(result);
  } catch (error) {
    writeCliLog({
      ts: new Date().toISOString(),
      alias,
      toolName,
      stage: 'executeTool:error',
      ok: false,
      duration_ms: Date.now() - startedAt,
      details: {
        error: error instanceof Error ? error.message : String(error),
      },
    });

    throw error;
  } finally {
    try {
      disposeOpencodeSdks?.();
    } finally {
      coreDb.close();
      pool.destroy();
    }
  }
}

function exitOnSignal(exitCode: number): void {
  disposeOpencodeSdks?.();
  process.exit(exitCode);
}

process.once('SIGINT', () => exitOnSignal(130));
process.once('SIGTERM', () => exitOnSignal(143));

void main()
  .then(() => {
    process.exit(0);
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
