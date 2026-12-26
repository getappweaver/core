import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

import type { NostrEvent } from 'nostr-tools';

import {
  capabilityCatalogLabel,
  matchesCapabilityCatalogFilter,
  normalizeCapabilityRelations,
  parseCapabilityCatalogFilter,
  parseCapabilityRelationTags,
  type CapabilityCatalogFilter,
  type PluginCapabilityRelations,
} from '@src/capabilities/relations';
import { writeRestartRequestedFile } from '@src/commands/bot/request-watch-restart';
import { monitoring } from '@src/core/monitoring';
import type { CoreUpdateSnapshot } from '@src/core/update-check';
import {
  authorHref,
  decodeNpub,
  fallbackAuthorIdentity,
  normalizeNip05,
  resolveNip05Identity,
  verifyNip05,
  type AuthorIdentity,
} from '@src/nostr/author-identity';
import {
  extractSha256FromUrl,
  fetchBlossomServerUrls,
  resolveVerifiedBlossomDataUrl,
} from '@src/nostr/blossom';
import { fetchNip65RelaySet, uniqueRelays } from '@src/nostr/nip65';
import {
  nostrRepoAddress,
  parseNostrRepoAddress,
  repoAddressAuthorNip05,
  repoAddressAuthorNpub,
} from '@src/nostr/repo-address';
import { installPluginDependencies } from '@src/plugin-lifecycle/dependencies';
import type { WebNodeRoot } from '@src/web/ui-schema';

import type { RouteCommandContext } from '../../dispatch';

import { catalogDestinations } from '../catalog-destinations';

import {
  attachPluginPayments,
  gatePluginPayment,
  purchaseOptions,
  type PluginPaymentState,
} from './payments';
import { renderPluginsInstallText } from './renderers/text';
import { renderPluginsInstallWeb } from './renderers/web';

const PLUGIN_KIND = 32107;

export const PLUGIN_QUERY_RELAYS = [
  'wss://relay.ditto.pub',
  'wss://relay.primal.net',
  'wss://nos.lol',
  'wss://nostr.mom',
];

const PLUGIN_QUERY_MAX_WAIT_MS = 10_000;
const AUTHOR_PROFILE_QUERY_MAX_WAIT_MS = 2_000;
const PLUGIN_ICON_MAX_BYTES = 1024 * 1024;
const PLUGIN_ICON_FETCH_TIMEOUT_MS = 5_000;

type RefEntry = {
  tag: string;
  coreApiVersion: string;
  changelog: string;
};

export type PluginCatalogEntry = {
  payment?: PluginPaymentState;
  catalogEvent?: NostrEvent;
  id: string;
  createdAt: number;
  pubkey: string;
  name: string;
  title: string;
  icon: string;
  iconUrl: string;
  iconSource: string;
  website: string;
  description: string;
  version: string;
  coreApiVersion: string;
  repo: string;
  repos: string[];
  author: AuthorIdentity;
  refs: RefEntry[];
  installedAlias: string | null;
  installedVersion: string | null;
  compatibleRef: RefEntry | null;
  coreCompatibilityVerified: boolean;
  latestRef: RefEntry | null;
  blockedUpdateRef: RefEntry | null;
  coreUpdateCanUnlockBlockedRef: boolean;
  changelogRefs: RefEntry[];
  updateAvailable: boolean;
  tags: string[];
  capabilities: PluginCapabilityRelations;
};

export type InstalledPluginEntry = {
  alias: string;
  name?: string;
  repo: string;
  version?: string;
};

type PluginsJson = {
  plugins: InstalledPluginEntry[];
};

type ResolvedPluginTarget = {
  repoId: string;
  pubkey: string;
  authorHint: string;
  relays: string[];
  repoAddress: string;
};

type QueryPluginCatalogOptions = {
  relays: string[] | null;
  authors: string[] | null;
};

type QueryPluginCatalogFlags = {
  skipIcons: boolean;
};

function isInstalledPluginEntry(entry: unknown): entry is InstalledPluginEntry {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    typeof (entry as InstalledPluginEntry).alias === 'string' &&
    (typeof (entry as InstalledPluginEntry).name === 'undefined' ||
      typeof (entry as InstalledPluginEntry).name === 'string') &&
    typeof (entry as InstalledPluginEntry).repo === 'string' &&
    (typeof (entry as InstalledPluginEntry).version === 'undefined' ||
      typeof (entry as InstalledPluginEntry).version === 'string')
  );
}

function normalizeInstalledPluginEntry(
  entry: InstalledPluginEntry,
): InstalledPluginEntry {
  return {
    alias: entry.alias,
    ...(entry.name ? { name: entry.name } : {}),
    repo: entry.repo,
    ...(entry.version ? { version: entry.version } : {}),
  };
}

export type PluginsInstallRepresentation = {
  coreVersion: string;
  coreUpdate: CoreUpdateSnapshot | null;
  relays: string[];
  entries: PluginCatalogEntry[];
  filter: string | null;
  catalogApp: string | null;
  allTags: string[];
  selectedTag: string | null;
};

function tagValue(tags: string[][], name: string): string {
  return tags.find((tag) => tag[0] === name)?.[1] ?? '';
}

function parsePluginEvent(event: NostrEvent): PluginCatalogEntry | null {
  const name = tagValue(event.tags, 'd');

  const repos = [
    ...new Set(
      event.tags
        .filter((tag) => tag[0] === 'repo' && tag[1]?.trim())
        .map((tag) => tag[1].trim()),
    ),
  ];

  const repo = repos[0] ?? '';

  if (!name || !repo) {
    return null;
  }

  const refs = event.tags
    .filter((tag) => tag[0] === 'ref' && tag[1] && tag[2] && tag[3])
    .map((tag) => ({
      tag: tag[1],
      coreApiVersion: tag[2],
      changelog: tag[3],
    }));

  const iconTag = event.tags.find((tag) => tag[0] === 'icon');

  const tags = [
    ...new Set(
      event.tags
        .filter((tag) => tag[0] === 't' && tag[1]?.trim())
        .map((tag) => tag[1].trim().toLowerCase())
        .filter((tag) => tag !== 'appweaver-plugin'),
    ),
  ];

  return {
    catalogEvent: event,
    id: event.id,
    createdAt: event.created_at,
    pubkey: event.pubkey,
    name,
    title: tagValue(event.tags, 'title'),
    icon: tagValue(event.tags, 'icon'),
    iconUrl: tagValue(event.tags, 'icon'),
    iconSource: iconTag?.[2] ?? '',
    website: tagValue(event.tags, 'website'),
    description: event.content,
    version: tagValue(event.tags, 'version'),
    coreApiVersion: tagValue(event.tags, 'coreApiVersion'),
    repo,
    repos,
    author: fallbackAuthorIdentity(event.pubkey),
    refs,
    installedAlias: null,
    installedVersion: null,
    compatibleRef: null,
    coreCompatibilityVerified: false,
    latestRef: refs.at(-1) ?? null,
    blockedUpdateRef: null,
    coreUpdateCanUnlockBlockedRef: false,
    changelogRefs: [],
    updateAvailable: false,
    tags,
    capabilities: parseCapabilityRelationTags(event.kind, event.tags),
  };
}

function repoAuthorHint(repo: string): string | null {
  if (!repo.startsWith('nostr://')) {
    return null;
  }

  const rest = repo.slice('nostr://'.length);
  const firstSegment = rest.split('/')[0]?.trim() ?? '';

  return firstSegment || null;
}

async function resolvePluginTarget(
  ctx: RouteCommandContext,
  target: string,
): Promise<ResolvedPluginTarget | null> {
  const parsed = parseNostrRepoAddress(target);

  if (!parsed) {
    return null;
  }

  const npubPubkey = repoAddressAuthorNpub(parsed.authorHint);
  const nip05 = repoAddressAuthorNip05(parsed.authorHint);
  const identity = npubPubkey ? null : await resolveNip05Identity(nip05 ?? '');
  const pubkey = npubPubkey ?? identity?.pubkey ?? '';

  const discoveryRelays = uniqueRelays([
    ...parsed.relayHints,
    ...(identity?.relays ?? []),
    ...PLUGIN_QUERY_RELAYS,
  ]);

  if (!pubkey) {
    return null;
  }

  const nip65Relays = await fetchNip65RelaySet({
    pool: ctx.pool,
    authorPubkey: pubkey,
    fallbackRelays: discoveryRelays,
  });

  const relays = uniqueRelays([
    ...discoveryRelays,
    ...nip65Relays.readRelays,
    ...nip65Relays.writeRelays,
  ]);

  return {
    repoId: parsed.repoId,
    pubkey,
    authorHint: parsed.authorHint,
    relays,
    repoAddress: nostrRepoAddress({
      authorHint: parsed.authorHint,
      repoId: parsed.repoId,
      relayHints: relays,
    }),
  };
}

function pluginTargetMatches({
  entry,
  normalizedTarget,
  resolvedTarget,
}: {
  entry: PluginCatalogEntry;
  normalizedTarget: string;
  resolvedTarget: ResolvedPluginTarget | null;
}): boolean {
  if (resolvedTarget) {
    return (
      entry.pubkey === resolvedTarget.pubkey &&
      [entry.name, suggestedAlias(entry.name), entry.repo]
        .filter(Boolean)
        .some((value) => {
          const parsed = parseNostrRepoAddress(value);

          return parsed
            ? parsed.repoId.toLowerCase() ===
                resolvedTarget.repoId.toLowerCase()
            : value.toLowerCase() === resolvedTarget.repoId.toLowerCase();
        })
    );
  }

  return [entry.id, entry.name, entry.title]
    .filter(Boolean)
    .some((value) => value.toLowerCase() === normalizedTarget);
}

async function queryProfileNip05(
  ctx: RouteCommandContext,
  pubkey: string,
): Promise<string | null> {
  const events = await ctx.pool.querySync(
    PLUGIN_QUERY_RELAYS,
    { kinds: [0], authors: [pubkey], limit: 1 },
    { maxWait: AUTHOR_PROFILE_QUERY_MAX_WAIT_MS },
  );

  const latest = events.sort((a, b) => b.created_at - a.created_at)[0];

  if (!latest) {
    return null;
  }

  try {
    const content = JSON.parse(latest.content) as { nip05?: unknown };

    return typeof content.nip05 === 'string' ? content.nip05 : null;
  } catch {
    return null;
  }
}

async function authorIdentityForEntry(
  ctx: RouteCommandContext,
  entry: PluginCatalogEntry,
): Promise<AuthorIdentity> {
  const hint = repoAuthorHint(entry.repo);
  const fallback = fallbackAuthorIdentity(entry.pubkey);

  if (!hint) {
    return fallback;
  }

  const [primaryHint, secondaryHint] = hint.split('|');
  const hintedPubkey = decodeNpub(primaryHint);

  if (hintedPubkey) {
    if (hintedPubkey !== entry.pubkey) {
      return fallback;
    }

    const nip05 = secondaryHint || (await queryProfileNip05(ctx, entry.pubkey));
    const normalized = nip05 ? normalizeNip05(nip05) : null;

    if (
      normalized &&
      (await verifyNip05({ nip05: normalized, expectedPubkey: entry.pubkey }))
    ) {
      return {
        label: normalized,
        href: authorHref(normalized),
        verified: true,
        nip05: normalized,
        lud16: null,
        lud06: null,
      };
    }

    return fallback;
  }

  const normalized = normalizeNip05(primaryHint);

  if (
    normalized &&
    (await verifyNip05({ nip05: normalized, expectedPubkey: entry.pubkey }))
  ) {
    return {
      label: normalized,
      href: authorHref(normalized),
      verified: true,
      nip05: normalized,
      lud16: null,
      lud06: null,
    };
  }

  return fallback;
}

async function attachAuthorIdentities(
  ctx: RouteCommandContext,
  entries: PluginCatalogEntry[],
): Promise<PluginCatalogEntry[]> {
  return Promise.all(
    entries.map(async (entry) => ({
      ...entry,
      author: await authorIdentityForEntry(ctx, entry),
    })),
  );
}

async function resolvePluginIcon(
  ctx: RouteCommandContext,
  entry: PluginCatalogEntry,
  serverUrls: string[],
): Promise<string> {
  if (
    (!entry.icon.startsWith('https://') && !entry.icon.startsWith('http://')) ||
    !extractSha256FromUrl(entry.icon)
  ) {
    return entry.icon;
  }

  return (
    (await resolveVerifiedBlossomDataUrl({
      sourceUrl: entry.icon,
      serverUrls,
      maxBytes: PLUGIN_ICON_MAX_BYTES,
      timeoutMs: PLUGIN_ICON_FETCH_TIMEOUT_MS,
    })) ?? entry.icon
  );
}

async function attachResolvedIcons(
  ctx: RouteCommandContext,
  entries: PluginCatalogEntry[],
): Promise<PluginCatalogEntry[]> {
  const serversByAuthor = new Map<string, Promise<string[]>>();

  function serverUrlsFor(entry: PluginCatalogEntry): Promise<string[]> {
    const existing = serversByAuthor.get(entry.pubkey);

    if (existing) {
      return existing;
    }

    const serverUrls = fetchBlossomServerUrls({
      pool: ctx.pool,
      relayUrls: PLUGIN_QUERY_RELAYS,
      authorPubkey: entry.pubkey,
    });

    serversByAuthor.set(entry.pubkey, serverUrls);

    return serverUrls;
  }

  return Promise.all(
    entries.map(async (entry) => {
      if (
        (!entry.icon.startsWith('https://') &&
          !entry.icon.startsWith('http://')) ||
        !extractSha256FromUrl(entry.icon)
      ) {
        return entry;
      }

      return {
        ...entry,
        icon: await resolvePluginIcon(ctx, entry, await serverUrlsFor(entry)),
      };
    }),
  );
}

function readCoreVersion(dmBotRoot: string): string {
  const pkgPath = join(dmBotRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string };

  return pkg.version;
}

export function readInstalledPlugins(
  dmBotRoot: string,
): InstalledPluginEntry[] {
  const pluginsJsonPath = join(dmBotRoot, 'plugins.json');

  if (!existsSync(pluginsJsonPath)) {
    return [];
  }

  const parsed = JSON.parse(
    readFileSync(pluginsJsonPath, 'utf8'),
  ) as PluginsJson;

  if (!Array.isArray(parsed.plugins)) {
    return [];
  }

  return parsed.plugins
    .filter(isInstalledPluginEntry)
    .map(normalizeInstalledPluginEntry);
}

function readPluginsJson(dmBotRoot: string): PluginsJson {
  const pluginsJsonPath = join(dmBotRoot, 'plugins.json');

  if (!existsSync(pluginsJsonPath)) {
    return { plugins: [] };
  }

  const parsed = JSON.parse(
    readFileSync(pluginsJsonPath, 'utf8'),
  ) as PluginsJson;

  if (!Array.isArray(parsed.plugins)) {
    return { plugins: [] };
  }

  return {
    plugins: parsed.plugins
      .filter(isInstalledPluginEntry)
      .map(normalizeInstalledPluginEntry),
  };
}

function writePluginsJson(dmBotRoot: string, data: PluginsJson): void {
  writeFileSync(
    join(dmBotRoot, 'plugins.json'),
    JSON.stringify(data, null, 2) + '\n',
    'utf8',
  );
}

function parseVersionParts(value: string): [number, number, number] | null {
  const match = value.trim().match(/^(?:\^)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/i);

  if (!match) {
    return null;
  }

  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2] ?? '0', 10),
    Number.parseInt(match[3] ?? '0', 10),
  ];
}

function compareVersionParts(
  left: [number, number, number],
  right: [number, number, number],
): number {
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) {
      return left[i] - right[i];
    }
  }

  return 0;
}

function coreVersionSatisfies(coreVersion: string, range: string): boolean {
  const normalizedRange = range.trim();
  const core = parseVersionParts(coreVersion);

  if (!core) {
    return false;
  }

  const majorOnly = normalizedRange.match(/^v?(\d+)$/i);

  if (majorOnly) {
    return String(core[0]) === majorOnly[1];
  }

  const minimum = parseVersionParts(normalizedRange);

  if (!minimum) {
    return false;
  }

  if (normalizedRange.startsWith('^')) {
    return core[0] === minimum[0] && compareVersionParts(core, minimum) >= 0;
  }

  return compareVersionParts(core, minimum) >= 0;
}

function latestCompatibleRef(
  refs: RefEntry[],
  coreVersion: string,
): RefEntry | null {
  return (
    refs
      .filter((ref) => coreVersionSatisfies(coreVersion, ref.coreApiVersion))
      .at(-1) ?? null
  );
}

function normalizeRefTag(tag: string): string {
  const normalized = tag.trim().toLowerCase();

  return normalized.startsWith('v') ? normalized.slice(1) : normalized;
}

function comparePluginVersions(left: string, right: string): number | null {
  const leftParts = parseVersionParts(left);
  const rightParts = parseVersionParts(right);

  if (!leftParts || !rightParts) {
    return null;
  }

  return compareVersionParts(leftParts, rightParts);
}

function isUpdateAvailable(
  installedVersion: string | null,
  compatibleRef: RefEntry | null,
): boolean {
  if (!compatibleRef) {
    return false;
  }

  if (!installedVersion) {
    return true;
  }

  if (
    normalizeRefTag(installedVersion) === normalizeRefTag(compatibleRef.tag)
  ) {
    return false;
  }

  const compared = comparePluginVersions(installedVersion, compatibleRef.tag);

  return compared === null ? true : compared < 0;
}

function isRefNewerThanInstalled({
  ref,
  installedVersion,
}: {
  ref: RefEntry;
  installedVersion: string | null;
}): boolean {
  if (!installedVersion) {
    return true;
  }

  if (normalizeRefTag(installedVersion) === normalizeRefTag(ref.tag)) {
    return false;
  }

  const compared = comparePluginVersions(installedVersion, ref.tag);

  return compared === null ? true : compared < 0;
}

function latestCoreVersionFromSnapshot(
  snapshot: CoreUpdateSnapshot | null,
): string | null {
  if (!snapshot) {
    return null;
  }

  return snapshot.remoteVersion ?? snapshot.localVersion;
}

function canCoreUpdateUnlockRef({
  ref,
  coreUpdate,
}: {
  ref: RefEntry | null;
  coreUpdate: CoreUpdateSnapshot | null;
}): boolean {
  if (!ref || coreUpdate?.state !== 'available') {
    return false;
  }

  const latestCoreVersion = latestCoreVersionFromSnapshot(coreUpdate);

  return latestCoreVersion
    ? coreVersionSatisfies(latestCoreVersion, ref.coreApiVersion)
    : false;
}

function blockedUpdateRefForEntry({
  refs,
  coreVersion,
  installedVersion,
  compatibleRef,
}: {
  refs: RefEntry[];
  coreVersion: string;
  installedVersion: string | null;
  compatibleRef: RefEntry | null;
}): RefEntry | null {
  const latestRef = refs.at(-1) ?? null;

  if (
    !latestRef ||
    coreVersionSatisfies(coreVersion, latestRef.coreApiVersion)
  ) {
    return null;
  }

  if (!isRefNewerThanInstalled({ ref: latestRef, installedVersion })) {
    return null;
  }

  if (
    compatibleRef &&
    normalizeRefTag(compatibleRef.tag) === normalizeRefTag(latestRef.tag)
  ) {
    return null;
  }

  return latestRef;
}

type ChangelogRefsForTargetProps = {
  refs: RefEntry[];
  installedVersion: string | null;
  compatibleRef: RefEntry | null;
};

function changelogRefsForTarget({
  refs,
  installedVersion,
  compatibleRef,
}: ChangelogRefsForTargetProps): RefEntry[] {
  if (!compatibleRef) {
    return [];
  }

  const targetVersion = compatibleRef.tag;

  return refs.filter((ref) => {
    const refToTarget = comparePluginVersions(ref.tag, targetVersion);

    if (refToTarget === null || refToTarget > 0) {
      return false;
    }

    if (!installedVersion) {
      return normalizeRefTag(ref.tag) === normalizeRefTag(targetVersion);
    }

    const refToInstalled = comparePluginVersions(ref.tag, installedVersion);

    return refToInstalled === null ? false : refToInstalled > 0;
  });
}

export function readLocalPluginPackageVersion({
  dmBotRoot,
  alias,
}: {
  dmBotRoot: string;
  alias: string;
}): string | null {
  const pkgPath = join(dmBotRoot, 'plugins', alias, 'package.json');

  if (!existsSync(pkgPath)) {
    return null;
  }

  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      version?: unknown;
    };

    return typeof pkg.version === 'string' && pkg.version.trim().length > 0
      ? pkg.version.trim()
      : null;
  } catch {
    return null;
  }
}

export function readLocalPluginPackageCapabilities({
  dmBotRoot,
  alias,
}: {
  dmBotRoot: string;
  alias: string;
}): PluginCapabilityRelations {
  const pkgPath = join(dmBotRoot, 'plugins', alias, 'package.json');

  if (!existsSync(pkgPath)) {
    return { provides: [], uses: [], requires: [] };
  }

  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      appweaver?: { capabilities?: unknown };
    };

    return normalizeCapabilityRelations(pkg.appweaver?.capabilities);
  } catch {
    return { provides: [], uses: [], requires: [] };
  }
}

export function suggestedAlias(pluginName: string): string {
  return pluginName
    .replace(/^(?:appweaver|dm-bot)-/, '')
    .replace(/-plugin$/, '');
}

function runGenerator(dmBotRoot: string): void {
  const result = Bun.spawnSync(['bun', 'run', 'scripts/generate-tools.ts'], {
    cwd: dmBotRoot,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  if (result.exitCode !== 0) {
    throw new Error(
      `Generator failed:\n${result.stdout.toString()}${result.stderr.toString()}`,
    );
  }
}

type ValidateResumableCheckoutProps = {
  pluginDir: string;
  entry: PluginCatalogEntry;
  acceptedRepos: string[];
};

function validateResumableCheckout({
  pluginDir,
  entry,
  acceptedRepos,
}: ValidateResumableCheckoutProps): void {
  const git = (args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], {
      cwd: pluginDir,
      stdout: 'pipe',
      stderr: 'pipe',
    });

    if (result.exitCode !== 0) {
      throw new Error(
        `Existing plugin directory is not a resumable checkout: ${pluginDir}`,
      );
    }

    return result.stdout.toString().trim();
  };

  const packagePath = join(pluginDir, 'package.json');

  if (
    !existsSync(packagePath) ||
    resolve(git(['rev-parse', '--show-toplevel'])) !== resolve(pluginDir)
  ) {
    throw new Error(
      `Existing directory is not this plugin's repository root: ${pluginDir}`,
    );
  }

  const pkg = JSON.parse(readFileSync(packagePath, 'utf8')) as {
    name?: unknown;
  };

  const origin = git(['remote', 'get-url', 'origin']);

  if (
    pkg.name !== entry.name ||
    !acceptedRepos.includes(origin) ||
    !entry.compatibleRef ||
    git(['rev-parse', 'HEAD']) !==
      git(['rev-parse', `refs/tags/${entry.compatibleRef.tag}^{commit}`]) ||
    git(['status', '--porcelain']).length > 0
  ) {
    throw new Error(
      `Existing checkout has different metadata, release, or local changes. Keep it backed up and resolve it before installing: ${pluginDir}`,
    );
  }
}

type InstallCatalogEntryProps = {
  ctx: RouteCommandContext;
  target: string;
  coreVersion: string;
  installedPlugins: InstalledPluginEntry[];
};

type InstallCatalogEntryResult = {
  success: boolean;
  message: string;
  output?: WebNodeRoot;
};

type UpdateInstalledCatalogEntryProps = {
  ctx: RouteCommandContext;
  entry: PluginCatalogEntry;
  resolvedTarget: ResolvedPluginTarget | null;
};

function updateInstalledCatalogEntry({
  ctx,
  entry,
  resolvedTarget,
}: UpdateInstalledCatalogEntryProps): InstallCatalogEntryResult {
  if (!entry.installedAlias) {
    return {
      success: false,
      message: `Plugin is not installed: ${entry.title || entry.name}.`,
    };
  }

  if (!entry.compatibleRef) {
    const latest = entry.latestRef
      ? `${entry.latestRef.tag} for core ${entry.latestRef.coreApiVersion}`
      : 'no release refs';

    return {
      success: false,
      message: `No compatible release for bot core ${readCoreVersion(ctx.dmBotRoot)}. Latest catalog ref: ${latest}.`,
    };
  }

  if (!entry.updateAvailable) {
    const installedVersion = entry.installedVersion ?? 'unknown';

    return {
      success: false,
      message: `Plugin ${entry.installedAlias} is already up to date (${installedVersion}).`,
    };
  }

  const pluginDir = join(ctx.dmBotRoot, 'plugins', entry.installedAlias);

  if (!existsSync(pluginDir)) {
    return {
      success: false,
      message: `Plugin directory does not exist: ${pluginDir}`,
    };
  }

  let fetchResult = Bun.spawnSync(['git', 'fetch', '--tags'], {
    cwd: pluginDir,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  if (fetchResult.exitCode !== 0) {
    for (const mirrorRepo of entry.repos) {
      const mirrorFetch = Bun.spawnSync(
        ['git', 'fetch', '--tags', mirrorRepo],
        {
          cwd: pluginDir,
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );

      if (mirrorFetch.exitCode === 0) {
        fetchResult = mirrorFetch;
        break;
      }
    }
  }

  if (fetchResult.exitCode !== 0) {
    throw new Error(
      `git fetch failed:\n${fetchResult.stdout.toString()}${fetchResult.stderr.toString()}`,
    );
  }

  const checkoutResult = Bun.spawnSync(
    ['git', 'checkout', entry.compatibleRef.tag],
    {
      cwd: pluginDir,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  if (checkoutResult.exitCode !== 0) {
    throw new Error(
      `git checkout failed:\n${checkoutResult.stdout.toString()}${checkoutResult.stderr.toString()}`,
    );
  }

  const pluginsData = readPluginsJson(ctx.dmBotRoot);

  const index = pluginsData.plugins.findIndex(
    (plugin) => plugin.alias === entry.installedAlias,
  );

  if (index === -1) {
    return {
      success: false,
      message: `Plugin ${entry.installedAlias} is not listed in plugins.json.`,
    };
  }

  const current = pluginsData.plugins[index];

  installPluginDependencies(pluginDir);

  pluginsData.plugins[index] = {
    alias: current.alias,
    ...(current.name ? { name: current.name } : {}),
    repo: resolvedTarget?.repoAddress ?? entry.repo,
  };

  writePluginsJson(ctx.dmBotRoot, pluginsData);
  runGenerator(ctx.dmBotRoot);
  writeRestartRequestedFile();

  const fromVersion = entry.installedVersion ?? 'unknown';

  return {
    success: true,
    message: `Updated ${entry.installedAlias}: ${fromVersion} → ${entry.compatibleRef.tag}.`,
  };
}

async function installCatalogEntry({
  ctx,
  target,
  coreVersion,
  installedPlugins,
}: InstallCatalogEntryProps): Promise<InstallCatalogEntryResult> {
  const resolvedTarget = await resolvePluginTarget(ctx, target);

  const entries = await attachInstalledState({
    entries: await queryPluginCatalog(ctx, {
      relays: resolvedTarget?.relays ?? null,
      authors: resolvedTarget ? [resolvedTarget.pubkey] : null,
    }),
    installedPlugins,
    coreVersion,
    coreUpdate: null,
    dmBotRoot: ctx.dmBotRoot,
  });

  const normalizedTarget = target.trim().toLowerCase();

  const entry = entries.find((candidate) =>
    pluginTargetMatches({
      entry: candidate,
      normalizedTarget,
      resolvedTarget,
    }),
  );

  if (!entry) {
    return {
      success: false,
      message: `Plugin not found in catalog: ${target}`,
    };
  }

  if (purchaseOptions(ctx).operation === 'info') {
    const info = await gatePluginPayment({ ctx, entry });

    if (info && typeof info !== 'string') {
      return { success: false, message: 'Purchase terms.', output: info };
    }
  }

  if (!entry.compatibleRef) {
    const latest = entry.latestRef
      ? `${entry.latestRef.tag} for core ${entry.latestRef.coreApiVersion}`
      : 'no release refs';

    return {
      success: false,
      message: `No compatible release for bot core ${coreVersion}. Latest catalog ref: ${latest}.`,
    };
  }

  if (entry.installedAlias && !entry.updateAvailable) {
    return updateInstalledCatalogEntry({ ctx, entry, resolvedTarget });
  }

  // Validate a leftover checkout before asking the user to buy or prove ownership.
  if (!entry.installedAlias) {
    const alias = suggestedAlias(entry.name);
    const existing = readPluginsJson(ctx.dmBotRoot);

    if (existing.plugins.some((plugin) => plugin.alias === alias)) {
      return {
        success: false,
        message: `Alias "${alias}" is already in use. Choose a different alias with the CLI installer.`,
      };
    }

    const pluginDir = join(ctx.dmBotRoot, 'plugins', alias);

    if (existsSync(pluginDir)) {
      validateResumableCheckout({
        pluginDir,
        entry,
        acceptedRepos: [
          ...entry.repos,
          ...(resolvedTarget ? [resolvedTarget.repoAddress] : []),
        ],
      });
    }
  }

  const gate = await gatePluginPayment({ ctx, entry });

  if (gate !== null) {
    return typeof gate === 'string'
      ? { success: false, message: gate }
      : { success: false, message: 'Purchase review required.', output: gate };
  }

  if (entry.installedAlias) {
    return updateInstalledCatalogEntry({ ctx, entry, resolvedTarget });
  }

  const alias = suggestedAlias(entry.name);
  const pluginsData = readPluginsJson(ctx.dmBotRoot);

  if (pluginsData.plugins.some((plugin) => plugin.alias === alias)) {
    return {
      success: false,
      message: `Alias "${alias}" is already in use. Use the CLI installer to choose a custom alias.`,
    };
  }

  const destDir = join(ctx.dmBotRoot, 'plugins', alias);

  if (existsSync(destDir)) {
    validateResumableCheckout({
      pluginDir: destDir,
      entry,
      acceptedRepos: [
        ...entry.repos,
        ...(resolvedTarget ? [resolvedTarget.repoAddress] : []),
      ],
    });
  } else {
    const cloneErrors: string[] = [];
    let cloned = false;

    for (const candidateRepo of entry.repos) {
      const cloneResult = Bun.spawnSync(
        [
          'git',
          'clone',
          '--branch',
          entry.compatibleRef.tag,
          '--depth',
          '1',
          candidateRepo,
          destDir,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );

      if (cloneResult.exitCode === 0) {
        cloned = true;
        break;
      }

      cloneErrors.push(
        `${candidateRepo}: ${cloneResult.stdout.toString()}${cloneResult.stderr.toString()}`.trim(),
      );
    }

    if (!cloned) {
      throw new Error(`git clone failed:\n${cloneErrors.join('\n')}`);
    }
  }

  installPluginDependencies(destDir);

  pluginsData.plugins.push({
    alias,
    name: entry.name,
    repo: resolvedTarget?.repoAddress ?? entry.repo,
  });

  writePluginsJson(ctx.dmBotRoot, pluginsData);
  try {
    runGenerator(ctx.dmBotRoot);
  } catch (error) {
    const latest = readPluginsJson(ctx.dmBotRoot);

    latest.plugins = latest.plugins.filter(
      (plugin) =>
        !(
          plugin.alias === alias &&
          plugin.name === entry.name &&
          plugin.repo === (resolvedTarget?.repoAddress ?? entry.repo)
        ),
    );

    writePluginsJson(ctx.dmBotRoot, latest);
    throw new Error(
      `Installation finalization failed. The checkout is kept for retry and any paid purchase remains valid.\n${error instanceof Error ? error.message : String(error)}`,
    );
  }

  writeRestartRequestedFile();

  return {
    success: true,
    message: `Installed ${entry.title || entry.name} as ${alias} @ ${entry.compatibleRef.tag}.`,
  };
}

type AttachInstalledStateProps = {
  entries: PluginCatalogEntry[];
  installedPlugins: InstalledPluginEntry[];
  coreVersion: string;
  coreUpdate: CoreUpdateSnapshot | null;
  dmBotRoot: string;
};

function resolveRepoAuthorPubkey(
  authorHint: string,
  cache: Map<string, Promise<string | null>>,
): Promise<string | null> {
  const cached = cache.get(authorHint);

  if (cached) {
    return cached;
  }

  const hints = authorHint
    .split('|')
    .map((hint) => hint.trim())
    .filter(Boolean);

  for (const hint of hints) {
    const npubPubkey = repoAddressAuthorNpub(hint);

    if (npubPubkey) {
      const resolved = Promise.resolve(npubPubkey);

      cache.set(authorHint, resolved);

      return resolved;
    }
  }

  const nip05Hint = hints
    .map((hint) => repoAddressAuthorNip05(hint))
    .find((hint): hint is string => hint !== null);

  if (!nip05Hint) {
    const resolved = Promise.resolve(null);

    cache.set(authorHint, resolved);

    return resolved;
  }

  const pending = resolveNip05Identity(nip05Hint)
    .then((identity) => identity?.pubkey ?? null)
    .catch(() => null);

  cache.set(authorHint, pending);

  return pending;
}

type FindInstalledForEntryProps = {
  entry: PluginCatalogEntry;
  installedPlugins: InstalledPluginEntry[];
  pubkeyCache: Map<string, Promise<string | null>>;
};

async function findInstalledForEntry({
  entry,
  installedPlugins,
  pubkeyCache,
}: FindInstalledForEntryProps): Promise<InstalledPluginEntry | undefined> {
  const fastMatch = installedPlugins.find(
    (plugin) =>
      plugin.repo === entry.repo ||
      plugin.name === entry.name ||
      plugin.alias === entry.name ||
      plugin.alias === suggestedAlias(entry.name),
  );

  if (fastMatch) {
    return fastMatch;
  }

  const entryParsed = parseNostrRepoAddress(entry.repo);

  if (!entryParsed) {
    return undefined;
  }

  const entryRepoId = entryParsed.repoId.toLowerCase();

  for (const plugin of installedPlugins) {
    const installedParsed = parseNostrRepoAddress(plugin.repo);

    if (!installedParsed) {
      continue;
    }

    if (installedParsed.repoId.toLowerCase() !== entryRepoId) {
      continue;
    }

    const installedPubkey = await resolveRepoAuthorPubkey(
      installedParsed.authorHint,
      pubkeyCache,
    );

    if (installedPubkey && installedPubkey === entry.pubkey) {
      return plugin;
    }
  }

  return undefined;
}

async function attachInstalledState({
  entries,
  installedPlugins,
  coreVersion,
  coreUpdate,
  dmBotRoot,
}: AttachInstalledStateProps): Promise<PluginCatalogEntry[]> {
  const pubkeyCache = new Map<string, Promise<string | null>>();
  const attached: PluginCatalogEntry[] = [];

  for (const entry of entries) {
    const installed = await findInstalledForEntry({
      entry,
      installedPlugins,
      pubkeyCache,
    });

    const verifiedRef = latestCompatibleRef(entry.refs, coreVersion);
    const latestRef = entry.refs.at(-1) ?? null;
    const compatibleRef = verifiedRef ?? latestRef;

    const installedVersion = installed
      ? readLocalPluginPackageVersion({ dmBotRoot, alias: installed.alias })
      : null;

    const blockedUpdateRef = blockedUpdateRefForEntry({
      refs: entry.refs,
      coreVersion,
      installedVersion,
      compatibleRef,
    });

    attached.push({
      ...entry,
      installedAlias: installed?.alias ?? null,
      installedVersion,
      compatibleRef,
      coreCompatibilityVerified: verifiedRef !== null,
      latestRef,
      blockedUpdateRef,
      coreUpdateCanUnlockBlockedRef: canCoreUpdateUnlockRef({
        ref: blockedUpdateRef,
        coreUpdate,
      }),
      changelogRefs: changelogRefsForTarget({
        refs: entry.refs,
        installedVersion,
        compatibleRef,
      }),
      updateAvailable: installed
        ? isUpdateAvailable(installedVersion, compatibleRef)
        : false,
    });
  }

  return attached.sort((a, b) => {
    const rank = (entry: PluginCatalogEntry): number =>
      entry.updateAvailable
        ? 0
        : entry.blockedUpdateRef
          ? 1
          : entry.installedAlias === null
            ? 2
            : 3;

    const diff = rank(a) - rank(b);

    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

export async function queryPluginCatalog(
  ctx: RouteCommandContext,
  options?: QueryPluginCatalogOptions,
  capabilityFilter?: CapabilityCatalogFilter,
  flags?: QueryPluginCatalogFlags,
): Promise<PluginCatalogEntry[]> {
  return monitoring.withSpan({
    name: 'plugins.catalog.query',
    attributes: {
      relays: uniqueRelays([...(options?.relays ?? []), ...PLUGIN_QUERY_RELAYS])
        .length,
      hasAuthorFilter: Boolean(options?.authors?.length),
      skipIcons: flags?.skipIcons ?? false,
    },
    parent: null,
    run: async () => {
      const eventsById = new Map<string, NostrEvent>();

      const relays = uniqueRelays([
        ...(options?.relays ?? []),
        ...catalogDestinations(ctx.seenDb),
        ...PLUGIN_QUERY_RELAYS,
      ]);

      const filter = {
        kinds: [PLUGIN_KIND],
        ...(options?.authors ? { authors: options.authors } : {}),
        ...(capabilityFilter
          ? { '#l': [capabilityCatalogLabel(capabilityFilter)] }
          : {}),
        limit: 50,
      };

      const spanSubscribe = monitoring.startSpan({
        name: 'plugins.catalog.subscribeMany',
        attributes: { relays: relays.length, limit: filter.limit },
        parent: null,
      });

      const events = await new Promise<NostrEvent[]>((resolve) => {
        let settled = false;

        const timer = setTimeout(
          () => finish('timeout'),
          PLUGIN_QUERY_MAX_WAIT_MS,
        );

        const sub = ctx.pool.subscribeMany(relays, filter, {
          maxWait: PLUGIN_QUERY_MAX_WAIT_MS,
          onevent: (event) => {
            eventsById.set(event.id, event as NostrEvent);
          },
          oneose: () => finish('eose'),
          onclose: () => {
            finish('closed');
          },
        });

        function finish(reason: 'closed' | 'eose' | 'timeout'): void {
          if (settled) {
            return;
          }

          settled = true;
          clearTimeout(timer);
          sub.close(`plugins install ${reason}`);
          resolve([...eventsById.values()]);
        }
      });

      spanSubscribe.end();

      const latestByPlugin = new Map<string, PluginCatalogEntry>();

      for (const event of events) {
        const parsed = parsePluginEvent(event);

        if (!parsed) {
          continue;
        }

        const key = `${parsed.pubkey}:${parsed.name}`;
        const existing = latestByPlugin.get(key);

        if (!existing || parsed.createdAt > existing.createdAt) {
          latestByPlugin.set(key, parsed);
        }
      }

      const entries = [...latestByPlugin.values()]
        .filter((entry) =>
          capabilityFilter
            ? matchesCapabilityCatalogFilter(
                entry.capabilities,
                capabilityFilter,
              )
            : true,
        )
        .sort((a, b) => a.name.localeCompare(b.name));

      const spanAuthors = monitoring.startSpan({
        name: 'plugins.catalog.attachAuthorIdentities',
        attributes: { entries: entries.length },
        parent: null,
      });

      const entriesWithAuthors = await attachAuthorIdentities(ctx, entries);

      spanAuthors.end();

      if (flags?.skipIcons) {
        return entriesWithAuthors;
      }

      const spanIcons = monitoring.startSpan({
        name: 'plugins.catalog.attachResolvedIcons',
        attributes: { entries: entriesWithAuthors.length },
        parent: null,
      });

      const result = await attachResolvedIcons(ctx, entriesWithAuthors);

      spanIcons.end();

      return result;
    },
  });
}

function requestedCatalogApp(ctx: RouteCommandContext): string | null {
  const payload = ctx.jsonPayload as {
    options?: { catalogApp?: unknown };
  } | null;

  if (typeof payload?.options?.catalogApp === 'string') {
    return payload.options.catalogApp.trim();
  }

  const index = ctx.args.indexOf('--catalog-app');

  return index >= 0 ? (ctx.args[index + 1]?.trim() ?? '') : null;
}

function requestedTag(ctx: RouteCommandContext): string | null {
  const index = ctx.args.indexOf('--tag');

  if (index >= 0) {
    return ctx.args[index + 1]?.trim().toLowerCase() || null;
  }

  const payload = ctx.jsonPayload as { options?: { tag?: unknown } } | null;

  return typeof payload?.options?.tag === 'string'
    ? payload.options.tag.trim().toLowerCase() || null
    : null;
}

function collectCatalogTags(entries: PluginCatalogEntry[]): string[] {
  return [...new Set(entries.flatMap((entry) => entry.tags))].sort((a, b) =>
    a.localeCompare(b),
  );
}

function requestedTarget(ctx: RouteCommandContext): string {
  const payload = ctx.jsonPayload as {
    arguments?: { target?: unknown };
  } | null;

  if (typeof payload?.arguments?.target === 'string') {
    return payload.arguments.target.trim();
  }

  for (let i = 1; i < ctx.args.length; i += 1) {
    const arg = ctx.args[i]?.trim() ?? '';

    if (!arg) {
      continue;
    }

    if (arg.startsWith('--')) {
      i += 1;
      continue;
    }

    return arg;
  }

  return '';
}

export async function handlePluginsInstall(
  ctx: RouteCommandContext,
): Promise<ReturnType<typeof renderPluginsInstallWeb> | string> {
  const catalogApp = requestedCatalogApp(ctx);
  const target = requestedTarget(ctx);

  if (catalogApp !== null && (target || !parseNostrRepoAddress(catalogApp))) {
    return 'Use --catalog-app with a Nostr repository address and no install target.';
  }

  const coreVersion = readCoreVersion(ctx.dmBotRoot);
  const coreUpdate = (await ctx.coreUpdateChecker?.checkNow()) ?? null;
  const installedPlugins = readInstalledPlugins(ctx.dmBotRoot);
  const capabilityFilter = parseCapabilityCatalogFilter(target);

  if (target && !capabilityFilter) {
    const result = await installCatalogEntry({
      ctx,
      target,
      coreVersion,
      installedPlugins,
    });

    if (result.output) {
      return result.output;
    }

    if (!result.success || ctx.source !== 'web') {
      return result.message;
    }

    const entries = await attachInstalledState({
      entries: await queryPluginCatalog(ctx),
      installedPlugins: readInstalledPlugins(ctx.dmBotRoot),
      coreVersion,
      coreUpdate,
      dmBotRoot: ctx.dmBotRoot,
    });

    return renderPluginsInstallWeb({
      coreVersion,
      coreUpdate,
      relays: PLUGIN_QUERY_RELAYS,
      entries: await attachPluginPayments(ctx, entries),
      filter: null,
      catalogApp: null,
      allTags: collectCatalogTags(entries),
      selectedTag: null,
    });
  }

  const selectedTag = catalogApp === null ? requestedTag(ctx) : null;

  const resolvedApp = catalogApp
    ? await resolvePluginTarget(ctx, catalogApp)
    : null;

  const entries =
    catalogApp === null
      ? await queryPluginCatalog(ctx, undefined, capabilityFilter ?? undefined)
      : resolvedApp
        ? (
            await queryPluginCatalog(ctx, {
              relays: resolvedApp.relays,
              authors: [resolvedApp.pubkey],
            })
          ).filter((entry) =>
            pluginTargetMatches({
              entry,
              normalizedTarget: catalogApp.toLowerCase(),
              resolvedTarget: resolvedApp,
            }),
          )
        : [];

  const allEntries = await attachInstalledState({
    entries,
    installedPlugins,
    coreVersion,
    coreUpdate,
    dmBotRoot: ctx.dmBotRoot,
  });

  const allTags = collectCatalogTags(allEntries);

  const filteredEntries = selectedTag
    ? allEntries.filter((entry) => entry.tags.includes(selectedTag))
    : allEntries;

  const representation: PluginsInstallRepresentation = {
    coreVersion,
    coreUpdate,
    relays: resolvedApp?.relays ?? PLUGIN_QUERY_RELAYS,
    entries: await attachPluginPayments(ctx, filteredEntries),
    filter: capabilityFilter ? target : null,
    catalogApp,
    allTags,
    selectedTag,
  };

  if (ctx.source === 'web') {
    return renderPluginsInstallWeb(representation);
  }

  return renderPluginsInstallText(representation, { prefix: ctx.prefix });
}
