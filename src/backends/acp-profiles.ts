import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

import {
  AcpProfileV1,
  AcpStdioLaunchSchema,
} from '@src/capabilities/acp-profile.v1';
import type { CapabilityProviderSummary } from '@src/capabilities/types';
import {
  deleteStoredAcpProfile,
  getStoredAcpProfile,
  listStoredAcpProfiles,
  setStoredAcpProfileEnabled,
  upsertStoredAcpProfile,
  type AcpProfileRecord,
  type CoreDb,
} from '@src/db';

export const CORE_ACP_PROVIDER_PREFIX = 'core:acp:';
export const LEGACY_AGY_PLUGIN_PROVIDER_ID =
  'appweaver-agy-plugin/acp-profile/v1';

const ALIAS_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const RESERVED_ALIASES = new Set([
  'opencode',
  'acp',
  'help',
  'list',
  'add',
  'save',
  'edit',
  'remove',
  'delete',
  'reset',
  'scan',
  'rescan',
  'toggle',
  'enable',
  'disable',
]);

export type BuiltinAcpPreset = {
  alias: string;
  title: string;
  args: string[];
  envOverride: string | null;
  binaryNames: string[];
  extraPaths: () => string[];
  installHint: string;
};

// npm-global shims live in %APPDATA%\npm on Windows. A bot process started
// from a terminal opened before Node.js was installed carries a stale PATH
// without that directory, so PATH-only detection misses globally installed
// ACP binaries. Absolute candidates make detection PATH-independent.
function windowsNpmBinaryPaths({
  binaryNames,
}: {
  binaryNames: readonly string[];
}): string[] {
  if (process.platform !== 'win32') {
    return [];
  }

  const appData = process.env.APPDATA?.trim();

  const npmDir = appData
    ? join(appData, 'npm')
    : join(homedir(), 'AppData', 'Roaming', 'npm');

  return binaryNames.map((name) => join(npmDir, `${name}.cmd`));
}

export const BUILTIN_ACP_PRESETS: readonly BuiltinAcpPreset[] = [
  {
    alias: 'agy',
    title: 'Antigravity',
    args: ['acp'],
    envOverride: 'APPWEAVER_AGY_EXECUTABLE',
    binaryNames: ['agy'],
    extraPaths: () => [join(homedir(), '.local', 'bin', 'agy')],
    installHint: 'Install Antigravity CLI (agy) and sign in on the host.',
  },
  {
    alias: 'claude',
    title: 'Claude Code',
    args: [],
    envOverride: null,
    binaryNames: ['claude-agent-acp', 'claude-code-acp'],
    extraPaths: () =>
      windowsNpmBinaryPaths({
        binaryNames: ['claude-agent-acp', 'claude-code-acp'],
      }),
    installHint:
      'Install claude-agent-acp globally (npm i -g @agentclientprotocol/claude-agent-acp) and sign in on the host.',
  },
  {
    alias: 'codex',
    title: 'Codex',
    args: [],
    envOverride: null,
    binaryNames: ['codex-acp'],
    extraPaths: () => windowsNpmBinaryPaths({ binaryNames: ['codex-acp'] }),
    installHint:
      'Run npm install -g @agentclientprotocol/codex-acp (use npm.cmd on Windows), then sign in with Codex on the host.',
  },
  {
    alias: 'gemini',
    title: 'Gemini CLI',
    args: ['--experimental-acp'],
    envOverride: null,
    binaryNames: ['gemini'],
    extraPaths: () => [],
    installHint: 'Install Gemini CLI (gemini) and sign in on the host.',
  },
  {
    alias: 'goose',
    title: 'Goose',
    args: ['acp'],
    envOverride: null,
    binaryNames: ['goose'],
    extraPaths: () => [join(homedir(), '.local', 'bin', 'goose')],
    installHint: 'Install Goose CLI (goose) on the host.',
  },
  {
    alias: 'kiro',
    title: 'Kiro',
    args: ['acp'],
    envOverride: null,
    binaryNames: ['kiro-cli'],
    extraPaths: () => [join(homedir(), '.local', 'bin', 'kiro-cli')],
    installHint: 'Install Kiro CLI (kiro-cli) on the host.',
  },
];

const BUILTIN_PRESET_MAP = new Map<string, BuiltinAcpPreset>(
  BUILTIN_ACP_PRESETS.map((preset) => [preset.alias, preset]),
);

const BUILTIN_ORDER = new Map<string, number>(
  BUILTIN_ACP_PRESETS.map((preset, index) => [preset.alias, index]),
);

let coreAcpDb: CoreDb | null = null;

export function coreAcpProviderId(alias: string): string {
  return `${CORE_ACP_PROVIDER_PREFIX}${alias}`;
}

export function parseCoreAcpProviderId(providerId: string): string | null {
  if (!providerId.startsWith(CORE_ACP_PROVIDER_PREFIX)) {
    return null;
  }

  const alias = providerId.slice(CORE_ACP_PROVIDER_PREFIX.length);

  return alias.length > 0 ? alias : null;
}

export function normalizeAcpProviderId(providerId: string): string {
  return providerId === LEGACY_AGY_PLUGIN_PROVIDER_ID
    ? coreAcpProviderId('agy')
    : providerId;
}

export function isExecutableFile(path: string): boolean {
  if (!isAbsolute(path) || path.length > 4_096 || path.includes('\0')) {
    return false;
  }

  try {
    accessSync(path, constants.X_OK);

    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function detectPresetExecutable(
  preset: BuiltinAcpPreset,
): string | null {
  if (preset.envOverride) {
    const configured = process.env[preset.envOverride]?.trim();

    if (configured) {
      return isExecutableFile(configured) ? configured : null;
    }
  }

  const candidates: Array<string | null> = [
    ...preset.binaryNames.map((name) => Bun.which(name)),
    ...preset.extraPaths(),
  ];

  const found = candidates.find(
    (candidate): candidate is string =>
      candidate !== null && isExecutableFile(candidate),
  );

  return found ?? null;
}

export function normalizeAcpAlias(raw: string): string {
  const alias = raw.trim().toLowerCase();

  if (!ALIAS_PATTERN.test(alias)) {
    throw new Error(
      'Alias must start with a letter or digit and use only lowercase letters, digits, hyphens, or underscores (max 32 chars).',
    );
  }

  if (RESERVED_ALIASES.has(alias)) {
    throw new Error(`Alias "${alias}" is reserved.`);
  }

  return alias;
}

export function parseAcpArgsText(raw: string): string[] {
  const input = raw.trim();

  if (input.length === 0) {
    return [];
  }

  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let tokenStarted = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;

    if (ch === '\0') {
      throw new Error('Launch arguments must not contain NUL characters.');
    }

    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === '\\' && i + 1 < input.length) {
        i += 1;
        current += input[i]!;
      } else {
        current += ch;
      }

      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      tokenStarted = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (tokenStarted) {
        args.push(current);
        current = '';
        tokenStarted = false;
      }

      continue;
    }

    if (ch === '\\' && i + 1 < input.length) {
      i += 1;
      current += input[i]!;
      tokenStarted = true;
      continue;
    }

    current += ch;
    tokenStarted = true;
  }

  if (quote !== null) {
    throw new Error('Launch arguments contain an unclosed quote.');
  }

  if (tokenStarted) {
    args.push(current);
  }

  if (args.length > 32) {
    throw new Error('At most 32 launch arguments are allowed.');
  }

  for (const arg of args) {
    if (arg.length > 4_096) {
      throw new Error('Launch argument exceeds maximum length of 4096 chars.');
    }
  }

  return args;
}

export function formatAcpArgsText(args: string[]): string {
  return args
    .map((arg) => {
      if (arg.length === 0 || /[\s"'\\]/.test(arg)) {
        return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      }

      return arg;
    })
    .join(' ');
}

export function resolveExecutableInput(raw: string): string {
  const trimmed = raw.trim();

  if (trimmed.length === 0) {
    return '';
  }

  if (trimmed.includes('\0') || trimmed.length > 4_096) {
    throw new Error('Executable path is invalid.');
  }

  if (isAbsolute(trimmed)) {
    if (!isExecutableFile(trimmed)) {
      throw new Error(`Executable not found or not executable: ${trimmed}`);
    }

    return trimmed;
  }

  if (trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(
      'Executable must be an absolute path or a command name available on PATH.',
    );
  }

  const resolved = Bun.which(trimmed);

  if (!resolved || !isExecutableFile(resolved)) {
    throw new Error(`Command not found on PATH: ${trimmed}`);
  }

  return resolved;
}

export function syncBuiltinAcpProfiles(db: CoreDb): {
  detected: string[];
  total: number;
} {
  const detected: string[] = [];

  for (const preset of BUILTIN_ACP_PRESETS) {
    const found = detectPresetExecutable(preset);
    const existing = getStoredAcpProfile({ db, alias: preset.alias });

    if (found) {
      detected.push(preset.alias);
    }

    if (!existing) {
      upsertStoredAcpProfile({
        db,
        alias: preset.alias,
        title: preset.title,
        executable: found ?? '',
        args: preset.args,
        source: 'builtin',
        enabled: found !== null,
        userModified: false,
      });

      continue;
    }

    if (existing.source !== 'builtin' || existing.userModified) {
      continue;
    }

    if (found) {
      const argsChanged =
        JSON.stringify(existing.args) !== JSON.stringify(preset.args);

      if (
        existing.executable !== found ||
        existing.title !== preset.title ||
        argsChanged ||
        !existing.enabled
      ) {
        upsertStoredAcpProfile({
          db,
          alias: preset.alias,
          title: preset.title,
          executable: found,
          args: preset.args,
          source: 'builtin',
          enabled: true,
          userModified: false,
        });
      }
    } else if (
      existing.executable.length > 0 &&
      !isExecutableFile(existing.executable)
    ) {
      upsertStoredAcpProfile({
        db,
        alias: preset.alias,
        title: preset.title,
        executable: '',
        args: preset.args,
        source: 'builtin',
        enabled: false,
        userModified: false,
      });
    }
  }

  return { detected, total: BUILTIN_ACP_PRESETS.length };
}

export function configureCoreAcpProfiles(db: CoreDb): void {
  coreAcpDb = db;
  syncBuiltinAcpProfiles(db);
}

export function getCoreAcpProfilesDb(): CoreDb | null {
  return coreAcpDb;
}

function effectiveExecutable(record: AcpProfileRecord): string {
  const preset = BUILTIN_PRESET_MAP.get(record.alias);

  if (preset?.envOverride && !record.userModified) {
    const envPath = process.env[preset.envOverride]?.trim();

    if (envPath) {
      return envPath;
    }
  }

  return record.executable;
}

function recordToProviderSummary(
  record: AcpProfileRecord,
): CapabilityProviderSummary {
  const providerId = coreAcpProviderId(record.alias);

  return {
    providerId,
    capability: AcpProfileV1.capability,
    source: {
      type: 'core',
      id: providerId,
      alias: record.alias,
      version: '1',
      title: record.title,
      description: null,
      iconUrl: null,
    },
  };
}

export function listActiveCoreAcpProfiles(
  db: CoreDb | null,
): CapabilityProviderSummary[] {
  if (!db) {
    return [];
  }

  return listStoredAcpProfiles(db)
    .filter(
      (record) =>
        record.enabled && isExecutableFile(effectiveExecutable(record)),
    )
    .sort((left, right) => {
      const leftOrder =
        BUILTIN_ORDER.get(left.alias) ?? Number.MAX_SAFE_INTEGER;

      const rightOrder =
        BUILTIN_ORDER.get(right.alias) ?? Number.MAX_SAFE_INTEGER;

      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }

      return left.alias.localeCompare(right.alias);
    })
    .map(recordToProviderSummary);
}

export type AcpProfileStatus = 'ready' | 'missing' | 'disabled';

export type AcpProfileView = {
  alias: string;
  providerId: string;
  title: string;
  executable: string;
  args: string[];
  source: 'builtin' | 'custom' | 'plugin';
  enabled: boolean;
  ready: boolean;
  status: AcpProfileStatus;
  userModified: boolean;
  installHint: string | null;
};

type ListAcpProfileViewsProps = {
  db: CoreDb;
  pluginProviders: CapabilityProviderSummary[];
};

export function listAcpProfileViews({
  db,
  pluginProviders,
}: ListAcpProfileViewsProps): AcpProfileView[] {
  const stored = listStoredAcpProfiles(db).map((record): AcpProfileView => {
    const executable = effectiveExecutable(record);
    const ready = isExecutableFile(executable);

    const status: AcpProfileStatus = !ready
      ? 'missing'
      : record.enabled
        ? 'ready'
        : 'disabled';

    return {
      alias: record.alias,
      providerId: coreAcpProviderId(record.alias),
      title: record.title,
      executable,
      args: record.args,
      source: record.source,
      enabled: record.enabled,
      ready,
      status,
      userModified: record.userModified,
      installHint: BUILTIN_PRESET_MAP.get(record.alias)?.installHint ?? null,
    };
  });

  stored.sort((left, right) => {
    const rank = (item: AcpProfileView): number => {
      if (item.status === 'ready') {
        return 0;
      }

      if (item.status === 'disabled') {
        return 1;
      }

      return 2;
    };

    const rankDiff = rank(left) - rank(right);

    if (rankDiff !== 0) {
      return rankDiff;
    }

    const leftOrder = BUILTIN_ORDER.get(left.alias) ?? Number.MAX_SAFE_INTEGER;

    const rightOrder =
      BUILTIN_ORDER.get(right.alias) ?? Number.MAX_SAFE_INTEGER;

    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }

    return left.alias.localeCompare(right.alias);
  });

  const plugins: AcpProfileView[] = pluginProviders.map((provider) => ({
    alias: provider.source.alias,
    providerId: provider.providerId,
    title: provider.source.title,
    executable: '(managed by plugin)',
    args: [],
    source: 'plugin',
    enabled: true,
    ready: true,
    status: 'ready',
    userModified: false,
    installHint: null,
  }));

  return [...stored, ...plugins];
}

export type ResolveCoreAcpLaunchResult =
  | {
      status: 'ready';
      launch: ReturnType<typeof AcpStdioLaunchSchema.parse>;
    }
  | {
      status: 'unavailable';
      reason: string;
    };

type ResolveCoreAcpLaunchProps = {
  db: CoreDb | null;
  providerId: string;
};

function resolveWindowsAcpNpmShim(shim: string, npmPackage: string) {
  // Launch npm's JavaScript entry point directly rather than executing a batch
  // file through cmd.exe, which would re-parse ACP profile arguments.
  const prefix = dirname(shim);
  const modules = join(prefix, 'node_modules');

  const entries = [join(modules, npmPackage, 'dist', 'index.js')];

  if (npmPackage === '@agentclientprotocol/codex-acp') {
    entries.push(
      join(modules, '@zed-industries', 'codex-acp', 'bin', 'codex-acp.js'),
    );
  }

  const entry = entries.find(isExecutableFile);

  const node = [
    join(prefix, 'node.exe'),
    Bun.which('node.exe'),
    ...[
      process.env.ProgramFiles,
      process.env.ProgramW6432,
      process.env['ProgramFiles(x86)'],
    ]
      .filter((dir): dir is string => Boolean(dir))
      .map((dir) => join(dir, 'nodejs', 'node.exe')),
  ].find(
    (candidate): candidate is string =>
      candidate !== null && isExecutableFile(candidate),
  );

  return entry && node ? { entry, node } : null;
}

export function resolveCoreAcpLaunch({
  db,
  providerId,
}: ResolveCoreAcpLaunchProps): ResolveCoreAcpLaunchResult {
  const normalized = normalizeAcpProviderId(providerId);
  const alias = parseCoreAcpProviderId(normalized);

  if (!alias || !db) {
    return { status: 'unavailable', reason: 'ACP profile is unavailable.' };
  }

  const record = getStoredAcpProfile({ db, alias });

  if (!record) {
    return {
      status: 'unavailable',
      reason: `ACP profile "${alias}" is not configured. Run /bot acp to manage profiles.`,
    };
  }

  if (!record.enabled) {
    return {
      status: 'unavailable',
      reason: `ACP profile "${record.title}" (${alias}) is disabled. Enable it in /bot acp.`,
    };
  }

  const executable = effectiveExecutable(record);

  if (!isExecutableFile(executable)) {
    const preset = BUILTIN_PRESET_MAP.get(alias);

    if (preset?.envOverride && process.env[preset.envOverride]?.trim()) {
      return {
        status: 'unavailable',
        reason: `${preset.envOverride} must be an absolute path to an executable file.`,
      };
    }

    return {
      status: 'unavailable',
      reason: `Executable for ACP profile "${record.title}" (${alias}) was not found. Configure it in /bot acp.`,
    };
  }

  const shimName = basename(executable).toLowerCase();

  const npmPackage =
    process.platform !== 'win32'
      ? null
      : alias === 'codex' && shimName === 'codex-acp.cmd'
        ? '@agentclientprotocol/codex-acp'
        : alias === 'claude' && shimName === 'claude-agent-acp.cmd'
          ? '@agentclientprotocol/claude-agent-acp'
          : null;

  const npmLaunch = npmPackage
    ? resolveWindowsAcpNpmShim(executable, npmPackage)
    : null;

  if (npmPackage && !npmLaunch) {
    return {
      status: 'unavailable',
      reason: `The ${record.title} ACP npm shim was found, but Node.js or the adapter package is missing. Install Node.js LTS and run npm.cmd install -g ${npmPackage}, then rescan in /bot acp.`,
    };
  }

  const parsed = AcpStdioLaunchSchema.safeParse({
    transport: 'stdio',
    executable: npmLaunch?.node ?? executable,
    args: npmLaunch ? [npmLaunch.entry, ...record.args] : record.args,
  });

  if (!parsed.success) {
    return {
      status: 'unavailable',
      reason: `ACP profile "${record.title}" (${alias}) has invalid launch settings.`,
    };
  }

  return { status: 'ready', launch: parsed.data };
}

export type SaveCoreAcpProfileProps = {
  db: CoreDb;
  alias: string;
  title: string;
  executable: string;
  argsText: string;
  enabled: boolean;
};

export function saveCoreAcpProfile({
  db,
  alias: rawAlias,
  title: rawTitle,
  executable: rawExecutable,
  argsText,
  enabled,
}: SaveCoreAcpProfileProps): AcpProfileRecord {
  const alias = normalizeAcpAlias(rawAlias);
  const existing = getStoredAcpProfile({ db, alias });
  const preset = BUILTIN_PRESET_MAP.get(alias);

  const title = rawTitle.trim() || existing?.title || preset?.title || alias;

  if (title.length > 80) {
    throw new Error('Title must be at most 80 characters.');
  }

  const executable = resolveExecutableInput(rawExecutable);
  const args = parseAcpArgsText(argsText);

  if (executable.length === 0 && (enabled || !preset)) {
    throw new Error(
      'Enter an absolute executable path or a command name available on PATH.',
    );
  }

  if (executable.length > 0) {
    const validated = AcpStdioLaunchSchema.safeParse({
      transport: 'stdio',
      executable,
      args,
    });

    if (!validated.success) {
      throw new Error(
        validated.error.issues[0]?.message ?? 'Invalid ACP launch settings.',
      );
    }
  }

  return upsertStoredAcpProfile({
    db,
    alias,
    title,
    executable,
    args,
    source: preset ? 'builtin' : (existing?.source ?? 'custom'),
    enabled: executable.length > 0 ? enabled : false,
    userModified: true,
  });
}

type ToggleCoreAcpProfileProps = {
  db: CoreDb;
  alias: string;
  enabled: boolean | null;
};

export function toggleCoreAcpProfile({
  db,
  alias: rawAlias,
  enabled,
}: ToggleCoreAcpProfileProps): AcpProfileRecord {
  const alias = rawAlias.trim().toLowerCase();
  const existing = getStoredAcpProfile({ db, alias });

  if (!existing) {
    throw new Error(`ACP profile not found: ${alias}`);
  }

  const nextEnabled = enabled ?? !existing.enabled;

  if (nextEnabled) {
    const currentExec = effectiveExecutable(existing);

    if (!isExecutableFile(currentExec)) {
      const preset = BUILTIN_PRESET_MAP.get(alias);
      const detected = preset ? detectPresetExecutable(preset) : null;

      if (detected) {
        return upsertStoredAcpProfile({
          db,
          alias: existing.alias,
          title: existing.title,
          executable: detected,
          args: existing.args,
          source: existing.source,
          enabled: true,
          userModified: true,
        });
      }

      throw new Error(
        `Cannot enable "${existing.title}": executable not found. Edit the profile to set its path.`,
      );
    }
  }

  const updated = setStoredAcpProfileEnabled({
    db,
    alias,
    enabled: nextEnabled,
  });

  if (!updated) {
    throw new Error(`ACP profile not found: ${alias}`);
  }

  return updated;
}

type RemoveOrResetCoreAcpProfileProps = {
  db: CoreDb;
  alias: string;
};

export function removeOrResetCoreAcpProfile({
  db,
  alias: rawAlias,
}: RemoveOrResetCoreAcpProfileProps): {
  action: 'removed' | 'reset';
  alias: string;
  title: string;
} {
  const alias = rawAlias.trim().toLowerCase();
  const existing = getStoredAcpProfile({ db, alias });

  if (!existing) {
    throw new Error(`ACP profile not found: ${alias}`);
  }

  const preset = BUILTIN_PRESET_MAP.get(alias);

  if (existing.source === 'builtin' && preset) {
    const detected = detectPresetExecutable(preset);

    upsertStoredAcpProfile({
      db,
      alias: preset.alias,
      title: preset.title,
      executable: detected ?? '',
      args: preset.args,
      source: 'builtin',
      enabled: detected !== null,
      userModified: false,
    });

    return { action: 'reset', alias: preset.alias, title: preset.title };
  }

  deleteStoredAcpProfile({ db, alias });

  return { action: 'removed', alias: existing.alias, title: existing.title };
}
