#!/usr/bin/env bun

// ---------------------------------------------------------------------------
// src/index.ts — Main entry point
// ---------------------------------------------------------------------------

/**
 * AppWeaver - Listens for private messages from master and replies.
 *
 * Environment variables:
 *   BOT_KEY                 - Bot's private key (hex)
 *   BOT_PUBKEY              - Bot's public key (hex) - optional, derived from BOT_KEY if omitted
 *   BOT_MASTER_PUBKEY       - Master's pubkey to listen to and reply to (hex)
 *   BOT_RELAYS              - Comma-separated relay URLs (e.g. wss://relay.ditto.pub,wss://relay.nos.social)
 *   DEBUG                   - Set to 1 for extra logging (subscription, received events, send targets)
 *   LOG                     - Set to 0 to suppress all log()/logError() output. Default 1.
 *   BOT_OPENCODE_SERVE_URL  - Attach to a running opencode server (e.g. http://localhost:4096)
 *   CASHU_DEFAULT_MINT_URL  - Default Cashu mint URL to use for auto-flow
 *   BOT_WEB_ENABLED         - Set to 0 to skip the local discovery server (default 1)
 *   BOT_WEB_HOST            - Host for local web (default 127.0.0.1)
 *   BOT_WEB_PORT            - Port for local web (default 5551)
 *   BOT_WEB_PUSH_PUBLIC_KEY - VAPID public key for Web Push (optional; all three push vars required to enable)
 *   BOT_WEB_PUSH_PRIVATE_KEY- VAPID private key (optional)
 *   BOT_WEB_PUSH_SUBJECT    - VAPID contact, e.g. mailto:you@example.com (optional)
 *
 * Command lines: the DM command prefix (default /) is stored in the core DB; run `bun run bot:setup` to set (e.g. . for mobile).
 *
 * Restart: when using watch, touch restart.requested in this directory to restart the bot.
 */

import { existsSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';

import { SimplePool } from 'nostr-tools/pool';
import { getPublicKey } from 'nostr-tools/pure';
import { hexToBytes } from 'nostr-tools/utils';

import { disposeAcpSessions } from './backends/acp';
import { configureCoreAcpProfiles } from './backends/acp-profiles';
import { createBackend } from './backends/factory';
import { initializeManagedOpencodeConfigs } from './backends/opencode-managed-config';
import {
  configureOpencodeRuntimeController,
  opencodeRuntimeController,
} from './backends/opencode-runtime-controller';
import {
  disposeAllOpencodeSdks,
  getOpenCodeAuthJsonPath,
} from './backends/opencode-sdk';
import { startLocalCli } from './cli/local-cli';
import { renderBotStatusText } from './commands/bot/status/renderers/text';
import { createBotStatusRepresentation } from './commands/bot/status/representation';
import { routeCommand } from './commands/dispatch';
import {
  createModelSourceCoordinator,
  registerCoreModelSource,
  type SessionModelSelection,
} from './core/model-source';
import { createNotificationPublisher } from './core/notifications';
import {
  getPromptPayloadValue,
  type PluginHostContext,
  type PromptFn,
  type PromptPayload,
} from './core/plugin';
import { createPluginAgentService } from './core/plugin-agent';
import {
  executeRegisteredPluginTool,
  finalizePluginRegistration,
  stopRegisteredPlugins,
} from './core/registry';
import { createCoreUpdateChecker } from './core/update-check';
import {
  CORE_MODEL_SOURCE_PROVIDER_ID,
  getActiveModelSourceProviderId,
  openCoreDb,
  initSkKeyEncryption,
  getDmCommandPrefix,
  getState,
  STATE_CURRENT_SESSION,
  getWorkspaceTarget,
  getRoutstrSkKey,
  needsSetupBillboard,
  readSetupConfigurationSnapshot,
} from './db';
import { getMissingRequiredBotEnv, loadBotConfig } from './env';
import { runAgentConversation } from './flow/agent-conversation';
import { registerCoreInferenceEndpoints } from './inference/core-provider';
import { C, debug, log } from './logger';
import { createSendReplyForSource, type MessageSource } from './messaging';
import {
  decryptSelfContentWithBunkerInteractive,
  signEncryptedSelfEventWithBunkerInteractive,
  signWithBunkerInteractive,
} from './nostr/bunker-sign';
import {
  closeNostrCacheDb,
  openNostrCacheDb,
  type NostrCacheDb,
} from './nostr/cache/db';
import {
  DEFAULT_NOSTR_CACHE_LIMITS,
  runNostrCacheMaintenance,
} from './nostr/cache/maintenance';
import {
  createDmSubscription,
  createSignAuthEvent,
  sendDm,
} from './nostr/nip17';
import { PROFILE_RELAYS_FOR_QUERY } from './nostr/nip65';
import {
  allowRelayOperation,
  filterBlockedReadRelays,
  installRelayNoticeTracking,
} from './nostr/relay-notices';
import {
  createNostrResolutionService,
  type NostrResolutionRuntime,
} from './nostr/resolution-service';
import { createWotServices } from './nostr/wot-service';
import { migrateNwcConnectionState } from './nwc/state';
import {
  dmBotRoot,
  getParentWorkspaceRoot,
  RESTART_REQUESTED_PATH,
} from './paths';
import { PROMPT_SESSION_EXIT } from './prompt-session';
import { asProviderDb } from './providers/db';
import {
  assertWebSession,
  getAppWeaverSessionTitle,
  getAppWeaverSessionWorkspace,
  listAppWeaverSessions,
} from './session';
import { initializeWorkspaceSkills } from './skills/manager';
import { openWalletDb } from './wallet/db';
import {
  disposeNativePiperService,
  getNativePiperStatus,
  startNativePiperService,
} from './web/native-tts';
import { publishWidgetIcons } from './web/publish-widget-icons';
import { notifyAllWebPushSubscriptions } from './web/push-send';
import { resolveHost, resolvePort, startLocalWebServer } from './web/server';
import {
  listSessionQuestionActions,
  registerSessionQuestionProvider,
  sessionQuestionRefreshKey,
} from './web/session-questions';
import { createSetupSecret } from './web/setup/secret';
import { ensureOpencodeParentWorkspaceAssets } from './workspace-assets';

let activeNostrCacheDb: NostrCacheDb | null = null;
let activeNostrResolutionRuntime: NostrResolutionRuntime | null = null;
let activePool: SimplePool | null = null;

async function closeActiveNostrResources(): Promise<void> {
  const runtime = activeNostrResolutionRuntime;
  const pool = activePool;

  activeNostrResolutionRuntime = null;
  activePool = null;

  try {
    if (runtime) {
      activeNostrCacheDb = null;
      await runtime.shutdown();
    } else if (activeNostrCacheDb) {
      const db = activeNostrCacheDb;

      activeNostrCacheDb = null;
      closeNostrCacheDb(db);
    }
  } finally {
    pool?.destroy();
  }
}

async function waitForever(): Promise<never> {
  return new Promise(() => {});
}

function startConfiguredPiperService(): void {
  const status = getNativePiperStatus(dmBotRoot);

  if (!status.serviceEnabled) {
    return;
  }

  void startNativePiperService(dmBotRoot)
    .then(() => log.info('Piper TTS service ready on http://127.0.0.1:5000/'))
    .catch((err) => {
      log.warn(
        `Piper TTS service failed to start: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
}

function readPackageVersion(): string {
  const packageJson = readFileSync(join(dmBotRoot, 'package.json'), 'utf-8');
  const packageJsonData = JSON.parse(packageJson) as { version: string };

  return packageJsonData.version;
}

function shouldShowSetupBillboard(missingEnv: string[]): boolean {
  return (
    process.argv.slice(2).includes('--setup') ||
    process.env.BOT_SETUP_BILLBOARD === '1' ||
    missingEnv.length > 0 ||
    needsSetupBillboard(readSetupConfigurationSnapshot())
  );
}

async function startSetupOnlyMode(props: {
  setupSecret: string;
  version: string;
  coreUpdateChecker: ReturnType<typeof createCoreUpdateChecker>;
  missingEnv: string[];
  setupBillboard: boolean;
}): Promise<never> {
  const seenDb = openCoreDb();
  configureCoreAcpProfiles(seenDb);
  const parentOfBotRoot = getParentWorkspaceRoot();

  await initializeManagedOpencodeConfigs({
    appweaverRoot: dmBotRoot,
    parentRoot: parentOfBotRoot,
  });

  ensureOpencodeParentWorkspaceAssets({
    workspace: getWorkspaceTarget(seenDb),
    dmBotRoot,
    parentOfBotRoot,
  });

  configureOpencodeRuntimeController({
    appweaver: dmBotRoot,
    parent: parentOfBotRoot,
  });

  registerCoreModelSource({ db: seenDb, dmBotRoot, parentOfBotRoot });
  registerCoreInferenceEndpoints({ db: seenDb, dmBotRoot, parentOfBotRoot });
  await finalizePluginRegistration();
  const prefix = getDmCommandPrefix(seenDb);

  const pool = new SimplePool({ enablePing: false, enableReconnect: false });
  pool.allowConnectingToRelay = allowRelayOperation;
  installRelayNoticeTracking(pool);
  const providerDb = asProviderDb(seenDb);
  const masterPubkey = process.env.BOT_MASTER_PUBKEY?.trim() ?? '';

  log.warn(
    `Setup mode: missing required env ${props.missingEnv.join(', ')}. Starting setup web server only.`,
  );

  const piperStatus = getNativePiperStatus(dmBotRoot);

  log.info(
    `${C.bold}Piper TTS:${C.reset} binary=${piperStatus.binaryPath} (${piperStatus.binaryExists ? 'found' : 'missing'}), model=${piperStatus.modelPath} (${piperStatus.modelExists ? 'found' : 'missing'})`,
  );

  log.info(`${C.bold}Piper libs:${C.reset} ${piperStatus.libraryPath}`);
  log.info(`${C.bold}OpenCode auth:${C.reset} ${getOpenCodeAuthJsonPath()}`);
  startConfiguredPiperService();

  function shutdownSetupMode(exitCode: number): void {
    disposeAllOpencodeSdks();
    disposeNativePiperService();
    process.exit(exitCode);
  }

  process.once('SIGINT', () => shutdownSetupMode(130));
  process.once('SIGTERM', () => shutdownSetupMode(143));
  process.once('SIGHUP', () => shutdownSetupMode(129));

  startLocalWebServer({
    prefix,
    version: props.version,
    botRelayUrls: [],
    parentOfBotRoot,
    dmBotRoot,
    attachUrl: null,
    coreUpdateChecker: props.coreUpdateChecker,
    botPubkey: null,
    seenDb,
    pool,
    walletDb: null,
    providerDb,
    config: {
      botKeyHex: '',
      botPubkey: null,
      masterPubkey,
      botRelayUrls: [],
      opencodeServeUrl: null,
      cashuMnemonic: null,
      cashuDefaultMintUrl: null,
      routstrBaseUrl:
        process.env.ROUTSTR_BASE_URL ?? 'https://api.routstr.com/v1',
      webPush: null,
      browser: {
        profileDir:
          process.env.BOT_BROWSER_PROFILE_DIR?.trim() ||
          join(dmBotRoot, '.data', 'browser-profile'),
        headless: process.env.BOT_BROWSER_HEADLESS === '1',
      },
    },
    wot: null,
    nostrResolution: null,
    setupSecret: props.setupSecret,
    setupMode: true,
    setupBillboard: props.setupBillboard,
    host: resolveHost(),
    port: resolvePort(),
  });

  return waitForever();
}

async function main() {
  // --- Restart & config ---
  if (existsSync(RESTART_REQUESTED_PATH)) {
    try {
      unlinkSync(RESTART_REQUESTED_PATH);
    } catch {
      // Ignore if file was already removed.
    }
  }

  const setupSecret = createSetupSecret();
  const VERSION = readPackageVersion();
  const coreUpdateChecker = createCoreUpdateChecker(dmBotRoot);
  const missingEnv = getMissingRequiredBotEnv();
  const setupBillboard = shouldShowSetupBillboard(missingEnv);

  if (missingEnv.length > 0) {
    return startSetupOnlyMode({
      setupSecret,
      version: VERSION,
      coreUpdateChecker,
      missingEnv,
      setupBillboard,
    });
  }

  const config = loadBotConfig();

  // --- Identity & Nostr setup ---
  const {
    botKeyHex,
    botPubkey: botPubkeyFromEnv,
    masterPubkey,
    botRelayUrls,
    opencodeServeUrl,
    cashuMnemonic,
  } = config;

  const botSecretKey = hexToBytes(botKeyHex);
  const botPubkey = botPubkeyFromEnv ?? getPublicKey(botSecretKey);

  if (botPubkeyFromEnv && botPubkey !== botPubkeyFromEnv) {
    log.error(
      `Bot pubkey mismatch. Expected: ${botPubkeyFromEnv}, Got: ${botPubkey}`,
    );

    process.exit(1);
  }

  initSkKeyEncryption(botKeyHex, botPubkey);

  // --- Databases ---
  // nostr-tools 2.24.1 dummy-REQ keepalives can miscount active subscriptions
  // and idle-close live DM/FIPS connections. Disable relay keepalives while
  // retaining automatic reconnection; revisit after a verified dependency fix.
  const pool = new SimplePool({ enablePing: false, enableReconnect: true });

  activePool = pool;
  pool.allowConnectingToRelay = allowRelayOperation;
  installRelayNoticeTracking(pool);
  const seenDb = openCoreDb();
  configureCoreAcpProfiles(seenDb);
  migrateNwcConnectionState(seenDb);
  const providerDb = asProviderDb(seenDb);
  const parentOfBotRoot = getParentWorkspaceRoot();

  await initializeManagedOpencodeConfigs({
    appweaverRoot: dmBotRoot,
    parentRoot: parentOfBotRoot,
  });

  configureOpencodeRuntimeController({
    appweaver: dmBotRoot,
    parent: parentOfBotRoot,
  });

  registerCoreModelSource({ db: seenDb, dmBotRoot, parentOfBotRoot });
  registerCoreInferenceEndpoints({ db: seenDb, dmBotRoot, parentOfBotRoot });
  const walletDb = cashuMnemonic ? openWalletDb(cashuMnemonic) : null;
  const nostrCacheDb = openNostrCacheDb();

  activeNostrCacheDb = nostrCacheDb;

  runNostrCacheMaintenance({
    db: nostrCacheDb,
    limits: DEFAULT_NOSTR_CACHE_LIMITS,
  });

  const nostrResolutionRuntime = createNostrResolutionService({
    db: nostrCacheDb,
    pool,
    nowMs: Date.now,
    filterReadRelays: filterBlockedReadRelays,
    profileRelays: PROFILE_RELAYS_FOR_QUERY,
    closeDbOnShutdown: true,
  });

  activeNostrResolutionRuntime = nostrResolutionRuntime;
  const nostrResolution = nostrResolutionRuntime.service;

  let shuttingDown = false;

  async function shutdown(exitCode: number): Promise<void> {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    disposeAcpSessions();
    disposeAllOpencodeSdks();
    disposeNativePiperService();
    await stopRegisteredPlugins();
    await closeActiveNostrResources();
    process.exit(exitCode);
  }

  process.once('SIGINT', () => void shutdown(130));
  process.once('SIGTERM', () => void shutdown(143));
  process.once('SIGHUP', () => void shutdown(129));

  initializeWorkspaceSkills({
    db: seenDb,
    dmBotRoot,
    workspaceRoots: [dmBotRoot, parentOfBotRoot],
  });

  ensureOpencodeParentWorkspaceAssets({
    workspace: getWorkspaceTarget(seenDb),
    dmBotRoot,
    parentOfBotRoot,
  });

  const signAuthEvent = createSignAuthEvent({ botSecretKey });

  // --- Startup logging & ready DM ---
  log.info(`${C.bold}Bot pubkey:${C.reset} ${botPubkey}`);
  log.info(`${C.bold}Master:${C.reset} ${masterPubkey}`);

  const piperStatus = getNativePiperStatus(dmBotRoot);

  log.info(
    `${C.bold}Piper TTS:${C.reset} binary=${piperStatus.binaryPath} (${piperStatus.binaryExists ? 'found' : 'missing'}), model=${piperStatus.modelPath} (${piperStatus.modelExists ? 'found' : 'missing'})`,
  );

  log.info(`${C.bold}Piper libs:${C.reset} ${piperStatus.libraryPath}`);
  log.info(`${C.bold}OpenCode auth:${C.reset} ${getOpenCodeAuthJsonPath()}`);
  startConfiguredPiperService();

  const prefix = getDmCommandPrefix(seenDb);

  const wot = createWotServices({
    db: seenDb,
    nostrResolution,
    rootPubkey: config.masterPubkey,
    fallbackRelays: botRelayUrls,
  });

  const pwdOutput = process.cwd();

  debug('PWD:', pwdOutput);

  const readyDmEnabled = (process.env.READY_ENABLED ?? '1') !== '0';

  const readyDmPromise = readyDmEnabled
    ? sendDm({
        pool,
        botRelayUrls,
        senderSecretKey: botSecretKey,
        recipientPubkey: masterPubkey,
        message: `Agent is ready.`,
        signAuthEvent,
      }).catch((err) => log.error(`Failed to send ready DM: ${String(err)}`))
    : Promise.resolve();

  const dmFilter = {
    kinds: [1059] as number[],
    '#p': [botPubkey],
    since: Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60,
  };

  debug('Subscription filter:', JSON.stringify(dmFilter));

  // --- Reply handling & job engine ---
  const sendReplyForSource = createSendReplyForSource({
    pool,
    botRelayUrls,
    senderSecretKey: botSecretKey,
    recipientPubkey: masterPubkey,
    signAuthEvent,
  });

  const pendingPrompts = new Map<MessageSource, (answer: string) => void>();

  /** Plugin `sendReply` mirrors the current inbound message source. */
  let replySource: MessageSource = 'nostr';

  function createPromptFnForSource(source: MessageSource): PromptFn {
    return async (message: string | PromptPayload): Promise<string> => {
      await sendReplyForSource(source, getPromptPayloadValue(message));

      return new Promise((resolve) => {
        pendingPrompts.set(source, resolve);
      });
    };
  }

  async function resolvePendingPromptIfAny(
    content: string,
    source: MessageSource,
  ): Promise<boolean> {
    const pendingPrompt = pendingPrompts.get(source);

    if (!pendingPrompt) {
      return false;
    }

    if (content.trim().startsWith(`${getDmCommandPrefix(seenDb)}exit`)) {
      await sendReplyForSource(source, 'Exiting...');

      pendingPrompts.delete(source);
      pendingPrompt(PROMPT_SESSION_EXIT);

      return true;
    }

    pendingPrompts.delete(source);
    pendingPrompt(content);

    return true;
  }

  // --- Plugins ---
  registerSessionQuestionProvider(masterPubkey);

  const pluginAgent = createPluginAgentService({
    db: seenDb,
    dmBotRoot,
    parentOfBotRoot,
    attachUrl: opencodeServeUrl,
  });

  const pluginContext: PluginHostContext = {
    pool,
    masterPubkey,
    agent: pluginAgent,
    notificationsFor: (source) =>
      createNotificationPublisher({
        db: seenDb,
        recipient: masterPubkey,
        source,
        flush: null,
      }),
    sessions: {
      pendingQuestions: (id) => ({
        refreshKey: sessionQuestionRefreshKey(id),
        actions: listSessionQuestionActions(masterPubkey, id),
      }),
      list: () =>
        listAppWeaverSessions(seenDb, getWorkspaceTarget(seenDb), 100),
      find: (id) => {
        try {
          assertWebSession(seenDb, id, getWorkspaceTarget(seenDb));
        } catch {
          return null;
        }

        return { id, title: getAppWeaverSessionTitle(seenDb, id) };
      },
    },
    workspace: {
      getActiveTarget: () => getWorkspaceTarget(seenDb),
      rootFor: (target) =>
        target === 'appweaver' ? dmBotRoot : parentOfBotRoot,
    },
    modelSource: {
      getActiveProviderId: (target) =>
        getActiveModelSourceProviderId(seenDb, target),
      withDrainedRuns: (work) =>
        opencodeRuntimeController.withDrainedRuns(work),
    },
    sendReply: (message: string) => sendReplyForSource(replySource, message),
    sendDm: (message: string) =>
      sendDm({
        pool,
        botRelayUrls,
        senderSecretKey: botSecretKey,
        recipientPubkey: masterPubkey,
        message,
        signAuthEvent,
      }),
    sendWebPush: async ({ title, body, url }) => {
      if (config.webPush === null) {
        return { status: 'disabled' as const };
      }

      const summary = await notifyAllWebPushSubscriptions({
        db: seenDb,
        config: config.webPush,
        title,
        body,
        url,
      });

      return { status: 'complete' as const, ...summary };
    },
    executePluginTool: (props) =>
      executeRegisteredPluginTool({
        ...props,
        prefix: getDmCommandPrefix(seenDb),
      }),
    wot,
    nostrResolution,
    getWotScore: (pubkey: string, rootPubkey?: string) =>
      pluginContext.wot.getWotScore(pubkey, rootPubkey),
    signWithBunker: (eventTemplate, bunkerName) =>
      signWithBunkerInteractive({
        db: seenDb,
        pool,
        eventTemplate,
        sendReply: (message: string) =>
          sendReplyForSource(replySource, message),
        promptFn: createPromptFnForSource(replySource),
        agent: pluginContext.agent,
        bunkerName,
      }),

    getRoutstrSkKey: () => getRoutstrSkKey(seenDb),
  };

  // Register plugins if generated/plugins.ts exists (created by install-plugin script)
  try {
    const { registerPlugins } = await import('../generated/plugins');
    log.info(`Registering plugins from ${join(dmBotRoot, 'plugins')}`);
    await registerPlugins(pluginContext);
    log.info('Plugin registration completed');
  } catch (err) {
    log.error(`Failed to register plugins: ${String(err)}`);
    log.error(`Run 'bun run scripts/install-plugin.ts' to install plugins`);
  } finally {
    await finalizePluginRegistration();
  }

  for (const workspace of ['parent', 'appweaver'] as const) {
    const selectedSource = getActiveModelSourceProviderId(seenDb, workspace);

    if (selectedSource !== CORE_MODEL_SOURCE_PROVIDER_ID) {
      // Restore the selected source in the background. Its provider is
      // responsible for waiting on any plugin-owned startup work; user runs
      // still pass through the source preflight and runtime admission gate.
      void createModelSourceCoordinator(seenDb)
        .setActiveSource(workspace, selectedSource)
        .catch(() => {
          log.warn(
            `Model source for ${workspace} could not be restored; OpenCode tasks remain blocked.`,
          );
        });
    }
  }

  const statusRep = await createBotStatusRepresentation({
    botRelayUrls,
    seenDb,
    version: VERSION,
    coreUpdate: coreUpdateChecker.getSnapshot(),
    dmBotRoot,
    parentOfBotRoot,
    attachUrl: opencodeServeUrl,
    sessionId: null,
  });

  const statusLines = renderBotStatusText(statusRep, { prefix });

  for (const line of statusLines.split('\n')) {
    log.info(line);
  }

  log.sep();

  startLocalWebServer({
    prefix,
    version: VERSION,
    botRelayUrls,
    parentOfBotRoot,
    dmBotRoot,
    attachUrl: opencodeServeUrl,
    coreUpdateChecker,
    botPubkey,
    seenDb,
    pool,
    walletDb,
    providerDb,
    config,
    wot,
    nostrResolution,
    setupSecret,
    setupMode: false,
    setupBillboard,
    host: resolveHost(),
    port: resolvePort(),
  });

  publishWidgetIcons(getDmCommandPrefix(seenDb));

  // --- Message handler: commands, session, agent run, reply ---
  async function handleUserMessage(
    content: string,
    source: MessageSource,
  ): Promise<void> {
    replySource = source;

    if (source === 'nostr' && config.webPush) {
      const preview = content.trim();
      const max = 140;

      const body =
        preview.length > max
          ? `${preview.slice(0, max)}…`
          : preview || '(empty)';

      void notifyAllWebPushSubscriptions({
        db: seenDb,
        config: config.webPush,
        title: 'AppWeaver',
        body,
        url: '/',
      }).catch((err: unknown) => {
        log.warn(`Web push failed for incoming Nostr message: ${String(err)}`);
      });
    }

    if (await resolvePendingPromptIfAny(content, source)) {
      return;
    }

    const promptFn = createPromptFnForSource(source);

    process.stdout.write(`${C.dim}${C.magenta} > ${content}${C.reset}\n`);

    const input = content.trim();
    const dmPrefix = getDmCommandPrefix(seenDb);

    const commandBackend = createBackend({
      backendName: 'opencode',
      dmBotRoot,
    });

    // Core built-in commands + plugins (prefix from core DB; default /)
    if (input.startsWith(dmPrefix)) {
      const reply = await routeCommand({
        input,
        prefix: dmPrefix,
        botRelayUrls,
        pool,
        seenDb,
        version: VERSION,
        parentOfBotRoot,
        dmBotRoot,
        attachUrl: opencodeServeUrl,
        coreUpdateChecker,
        backend: commandBackend,
        botPubkey,
        walletDb,
        providerDb,
        nostrResolution,
        config,
        source,
        sessionId: null,
        sendReply: (message: string) => sendReplyForSource(source, message),
        sendDm: pluginContext.sendDm,
        promptFn,
        signEncryptedSelfEvent: ({ kind, plaintext, tags }) =>
          signEncryptedSelfEventWithBunkerInteractive({
            db: seenDb,
            pool,
            ownerPubkey: masterPubkey,
            kind,
            plaintext,
            tags,
            sendReply: (message: string) => sendReplyForSource(source, message),
            promptFn,
          }),
        decryptSelfContent: (ciphertext) =>
          decryptSelfContentWithBunkerInteractive({
            db: seenDb,
            pool,
            ownerPubkey: masterPubkey,
            ciphertext,
            sendReply: (message: string) => sendReplyForSource(source, message),
            promptFn,
          }),
      });

      if (reply) {
        await sendReplyForSource(source, reply);
      } else {
        log.warn('No command reply. Sending default reply.');

        await sendReplyForSource(
          source,
          `No response (command may need to start with ${dmPrefix}). Use ${dmPrefix}help for commands.`,
        );
      }

      return;
    }

    const workspace = getWorkspaceTarget(seenDb);

    await opencodeRuntimeController.withPreparedRun({
      workspace,
      prepare: () => {
        const coordinator = createModelSourceCoordinator(seenDb);
        const dmSessionId = getState(seenDb, STATE_CURRENT_SESSION);
        let sessionSelection: SessionModelSelection | null = null;

        if (dmSessionId) {
          try {
            if (
              getAppWeaverSessionWorkspace(seenDb, dmSessionId) === workspace
            ) {
              sessionSelection = coordinator.getSessionRunSelection({
                sessionId: dmSessionId,
              });
            }
          } catch {
            sessionSelection = null;
          }
        }

        return coordinator.prepareRun(
          workspace,
          'opencode',
          sessionSelection ?? undefined,
        );
      },
      run: async (prepared) => {
        const backend = createBackend({
          backendName: 'opencode',
          dmBotRoot,
        });

        await runAgentConversation({
          content,
          source,
          sendReplyForSource,
          backend,
          prepared,
          seenDb,
          dmBotRoot,
          parentOfBotRoot,
        });
      },
    });
  }

  // --- Start DM subscription and optional local CLI ---
  const startDmSubscription = createDmSubscription({
    pool,
    botRelayUrls,
    dmFilter,
    signAuthEvent,
    seenDb,
    botSecretKey,
    masterPubkey,
    onMessage: (content) => handleUserMessage(content, 'nostr'),
    reconnectBaseMs: 2_000,
    reconnectMaxMs: 60_000,
  });

  if (process.stdin.isTTY) {
    readyDmPromise.finally(() =>
      startLocalCli({
        prefix,
        onMessage: (input) => handleUserMessage(input, 'local'),
        resolvePendingPromptFirst: (line) =>
          resolvePendingPromptIfAny(line, 'local'),
      }),
    );
  }

  startDmSubscription();
}

main().catch(async (err) => {
  console.error(err);
  disposeAcpSessions();
  disposeAllOpencodeSdks();
  disposeNativePiperService();
  await stopRegisteredPlugins();
  await closeActiveNostrResources();
  process.exit(1);
});
