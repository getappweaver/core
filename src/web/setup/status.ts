import { statSync } from 'node:fs';
import { join } from 'node:path';

import { getDmCommandPrefix, getLinting, getWorkspaceTarget } from '@src/db';
import { parseRelayUrls } from '@src/env';
import { findExecutablePath } from '@src/executable';
import { getNativePiperStatus } from '@src/web/native-tts';

import {
  discoverFips,
  discoverLan,
  FIPSCTL_CANDIDATES,
  isCompanionEnabled,
} from '../companion-defaults';
import type { WebRouteContext } from '../routes';

type EnvStatus = {
  botKey: boolean;
  botPubkey: boolean;
  masterPubkey: boolean;
  relays: boolean;
  cashuMnemonic: boolean;
  webPush: boolean;
  piperBinaryPath: boolean;
  piperModelPath: boolean;
  piperLibraryPath: boolean;
  piperServiceEnabled: boolean;
};

type DependencyStatusProps = {
  name: string;
  command: string;
  required: boolean;
  installHint: string;
  installUrl: string | null;
  installCommand: string | null;
};

export type SetupDependencyStatus = {
  name: string;
  command: string;
  installed: boolean;
  path: string | null;
  required: boolean;
  installHint: string;
  installUrl: string | null;
  installCommand: string | null;
};

export type SetupStatus = {
  ok: true;
  configured: boolean;
  env: EnvStatus;
  defaults: {
    workspace: string;
    linting: string;
    readyNotification: boolean;
  };
  runtime: {
    version: string;
    setupMode: boolean;
    prefix: string;
    relayCount: number;
    relays: string[];
    botPubkey: string | null;
    masterPubkey: string | null;
  };
  piper: {
    binaryPath: string;
    binaryExists: boolean;
    modelPath: string;
    modelExists: boolean;
    libraryPath: string;
    serviceEnabled: boolean;
  };
  dependencies: SetupDependencyStatus[];
  fips: ReturnType<typeof fipsSetupStatus>;
};

function fipsSetupStatus(db: WebRouteContext['seenDb']) {
  const node = discoverFips();

  const tool =
    FIPSCTL_CANDIDATES.map(findExecutablePath).find((path) => path !== null) ??
    node?.bin ??
    null;

  const standardConfig =
    process.platform === 'darwin' || process.platform === 'freebsd'
      ? '/usr/local/etc/fips/fips.yaml'
      : process.platform === 'linux'
        ? '/etc/fips/fips.yaml'
        : process.platform === 'win32' && process.env.ProgramData
          ? join(process.env.ProgramData, 'fips', 'fips.yaml')
          : null;

  let configFileFound = false;

  if (standardConfig) {
    try {
      configFileFound = statSync(standardConfig).isFile();
    } catch {
      // The service may use a custom path or restrict access to its config.
    }
  }

  return {
    platform: process.platform,
    architecture: process.arch,
    tool,
    meshAddress: node?.host ?? null,
    lanEndpoint: node ? discoverLan(node.bin) || null : null,
    persistent: node?.persistent ?? null,
    tunnel: node?.tunnel ?? null,
    standardConfig: tool || configFileFound ? standardConfig : null,
    configFileFound,
    companionDisabled: !isCompanionEnabled(db),
  };
}

function dependencyStatus(props: DependencyStatusProps): SetupDependencyStatus {
  const path = findExecutablePath(props.command);

  return {
    ...props,
    installed: path !== null,
    path,
  };
}

function setupDependencies(piperConfigured: boolean): SetupDependencyStatus[] {
  const piper = dependencyStatus({
    name: 'Piper',
    command: 'piper',
    required: false,
    installHint:
      'Install Piper TTS, then reload this page. Use the detected path in Piper Speech below, or enter a command such as python3 -m piper.',
    installUrl: 'https://github.com/OHF-Voice/piper1-gpl',
    installCommand: 'pip install piper-tts',
  });

  return [
    dependencyStatus({
      name: 'Bun',
      command: 'bun',
      required: true,
      installHint: 'Install Bun from https://bun.sh/docs/installation',
      installUrl: 'https://bun.sh/docs/installation',
      installCommand: null,
    }),
    dependencyStatus({
      name: 'Python',
      command: 'python3',
      required: false,
      installHint:
        'Python is optional, but may be needed if you install Piper through pip.',
      installUrl: 'https://www.python.org/downloads/',
      installCommand: null,
    }),
    dependencyStatus({
      name: 'Git',
      command: 'git',
      required: true,
      installHint: 'Install Git from https://git-scm.com/downloads',
      installUrl: 'https://git-scm.com/downloads',
      installCommand: null,
    }),
    dependencyStatus({
      name: 'OpenCode',
      command: 'opencode',
      required: false,
      installHint: 'Install OpenCode to run AI sessions.',
      installUrl: 'https://opencode.ai/',
      installCommand: null,
    }),
    dependencyStatus({
      name: 'ngit',
      command: 'ngit',
      required: true,
      installHint: 'Install ngit for Nostr Git remotes and plugin updates.',
      installUrl: 'https://gitworkshop.dev/ngit',
      installCommand: null,
    }),
    dependencyStatus({
      name: 'nak',
      command: 'nak',
      required: false,
      installHint:
        'Install nak, the Nostr Army Knife, for optional Nostr event tooling.',
      installUrl: 'https://github.com/fiatjaf/nak#nak-the-nostr-army-knife',
      installCommand:
        'curl -sSL https://raw.githubusercontent.com/fiatjaf/nak/master/install.sh | sh',
    }),
    { ...piper, installed: piper.installed || piperConfigured },
  ];
}

function hasEnv(name: string): boolean {
  return (process.env[name]?.trim() ?? '').length > 0;
}

export function createSetupStatus(ctx: WebRouteContext): SetupStatus {
  const relays = parseRelayUrls(process.env.BOT_RELAYS ?? '');
  const piper = getNativePiperStatus(ctx.dmBotRoot);
  const fips = fipsSetupStatus(ctx.seenDb);

  const env: EnvStatus = {
    botKey: hasEnv('BOT_KEY'),
    botPubkey: hasEnv('BOT_PUBKEY'),
    masterPubkey: hasEnv('BOT_MASTER_PUBKEY'),
    relays: hasEnv('BOT_RELAYS'),
    cashuMnemonic: hasEnv('CASHU_MNEMONIC'),
    webPush:
      hasEnv('BOT_WEB_PUSH_PUBLIC_KEY') &&
      hasEnv('BOT_WEB_PUSH_PRIVATE_KEY') &&
      hasEnv('BOT_WEB_PUSH_SUBJECT'),
    piperBinaryPath: hasEnv('BOT_PIPER_BINARY_PATH'),
    piperModelPath: hasEnv('BOT_PIPER_MODEL_PATH'),
    piperLibraryPath: hasEnv('BOT_PIPER_LIBRARY_PATH'),
    piperServiceEnabled: hasEnv('BOT_PIPER_SERVICE_ENABLED'),
  };

  return {
    ok: true,
    configured: env.botKey && env.masterPubkey && env.relays,
    env,
    defaults: {
      workspace: getWorkspaceTarget(ctx.seenDb),
      linting: getLinting(ctx.seenDb),
      readyNotification: (process.env.READY_ENABLED ?? '1') !== '0',
    },
    runtime: {
      version: ctx.version,
      setupMode: ctx.setupMode,
      prefix: getDmCommandPrefix(ctx.seenDb),
      relayCount: relays.length,
      relays,
      botPubkey: ctx.botPubkey,
      masterPubkey: process.env.BOT_MASTER_PUBKEY?.trim() || null,
    },
    piper: {
      binaryPath: process.env.BOT_PIPER_BINARY_PATH?.trim() ?? '',
      binaryExists: piper.binaryExists,
      modelPath: piper.modelPath,
      modelExists: piper.modelExists,
      libraryPath: piper.libraryPath,
      serviceEnabled: piper.serviceEnabled,
    },
    fips,
    dependencies: [
      ...setupDependencies(piper.binaryExists),
      {
        name: 'FIPS (Android Companion)',
        command: 'fipsctl',
        path: fips.tool,
        installed: fips.tool !== null,
        required: false,
        installHint:
          'See FIPS for Android Companion below to install and configure the upstream service.',
        installUrl: '#setup-fips',
        installCommand: null,
      },
    ],
  };
}
