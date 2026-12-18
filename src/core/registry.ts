// ---------------------------------------------------------------------------
// src/core/registry.ts — Plugin registry
// ---------------------------------------------------------------------------

import { join } from 'path';

import type { PluginCapabilityRelations } from '@src/capabilities/relations';
import type { CapabilityProviderSource } from '@src/capabilities/types';
import { log } from '@src/logger';
import { dmBotRoot } from '@src/paths';
import type { PaymentApp } from '@src/payments/types';
import type { WebHandlerResult } from '@src/web/ui-schema';
import {
  isRemoteWidgetIcon,
  publishedWidgetIconPath,
} from '@src/web/widget-icon-path';

import {
  capabilityRegistry,
  createCapabilityClient,
} from './capabilities/registry';
import { monitoring } from './monitoring';
import type {
  BotPlugin,
  ExecutePluginToolProps,
  PluginContext,
  PluginHostContext,
  PluginInvocationContext,
  PluginPackageJson,
} from './plugin';
import { parsePluginPackageJson } from './plugin';

const byAlias = new Map<string, BotPlugin>();
const contextByAlias = new Map<string, PluginContext>();
const capabilityRelationsByAlias = new Map<string, PluginCapabilityRelations>();
const paymentAppByAlias = new Map<string, PaymentApp>();

type RegisterPluginProps = {
  alias?: string;
  plugin: BotPlugin;
  ctx: PluginHostContext;
};

type CreatePluginScopedContextProps = {
  plugin: BotPlugin;
  ctx: PluginHostContext;
};

function createPluginScopedContext({
  plugin,
  ctx,
}: CreatePluginScopedContextProps): PluginContext {
  const capabilities = createCapabilityClient({
    registry: capabilityRegistry,
    caller: {
      type: 'plugin',
      pluginName: plugin.identity.name,
      alias: plugin.identity.alias,
    },
  });

  const scoped = {
    capabilities,
    monitoring,
    notifications: ctx.notificationsFor?.(plugin.identity.alias),
  } as PluginContext;

  const source = ctx as unknown as Record<string, unknown>;
  const target = scoped as unknown as Record<string, unknown>;

  for (const key of Object.keys(ctx)) {
    if (key === 'notificationsFor') {
      continue;
    }

    Object.defineProperty(target, key, {
      enumerable: true,
      configurable: false,
      get: () => source[key],
      set: (value: unknown) => {
        source[key] = value;
      },
    });
  }

  return scoped;
}

function providerIconUrl(icon: string | null, alias: string): string | null {
  if (!icon) {
    return null;
  }

  if (isRemoteWidgetIcon(icon)) {
    return icon;
  }

  const path = publishedWidgetIconPath({ icon, pluginAlias: alias });

  return path ? `/${path}` : null;
}

function capabilityProviderSource(
  installedAlias: string,
  pkg: PluginPackageJson,
): CapabilityProviderSource {
  return {
    type: 'plugin',
    pluginName: pkg.name,
    alias: installedAlias,
    version: pkg.version,
    title: pkg.title,
    description: pkg.description,
    iconUrl: providerIconUrl(pkg.icon, installedAlias),
  };
}

export function registerPlugin({ alias, plugin, ctx }: RegisterPluginProps) {
  const installedAlias = alias ?? plugin.identity.alias;

  if (plugin.identity.alias !== installedAlias) {
    throw new Error(
      `Plugin alias mismatch: installed as "${installedAlias}" but claimed "${plugin.identity.alias}"`,
    );
  }

  if (byAlias.has(installedAlias)) {
    throw new Error(
      `Plugin alias collision: "${installedAlias}" already registered`,
    );
  }

  const databasePath = join(dmBotRoot, 'plugins', installedAlias, 'db.sqlite');

  log.info(
    `Registering plugin: ${installedAlias} creating database at ${databasePath}`,
  );

  const scopedContext = createPluginScopedContext({ plugin, ctx });
  const providers = plugin.capabilityProviders ?? [];

  const pkg = parsePluginPackageJson({
    pluginDir: join(dmBotRoot, 'plugins', installedAlias),
  });

  if (!pkg) {
    throw new Error(
      `Cannot register ${installedAlias}: invalid package metadata.`,
    );
  }

  if (
    pkg.name !== plugin.identity.name ||
    pkg.version !== plugin.identity.version
  ) {
    throw new Error(
      `Cannot register ${installedAlias}: package identity does not match runtime identity.`,
    );
  }

  const source =
    providers.length > 0 ? capabilityProviderSource(installedAlias, pkg) : null;

  if (source) {
    capabilityRegistry.validateProviders({ source, providers });
  }

  plugin.onInit(scopedContext);

  if (source) {
    capabilityRegistry.registerProviders({
      source,
      providers,
    });
  }

  byAlias.set(installedAlias, plugin);
  contextByAlias.set(installedAlias, scopedContext);
  capabilityRelationsByAlias.set(installedAlias, pkg.capabilities);

  paymentAppByAlias.set(installedAlias, {
    pluginName: pkg.name,
    pluginAlias: installedAlias,
    title: pkg.title,
    iconUrl: providerIconUrl(pkg.icon, installedAlias),
  });
}

type ExecuteRegisteredPluginToolProps = ExecutePluginToolProps & {
  prefix: string;
};

function closeToolDatabase(db: unknown): void {
  if (
    db &&
    typeof db === 'object' &&
    'close' in db &&
    typeof db.close === 'function'
  ) {
    db.close();
  }
}

export async function executeRegisteredPluginTool({
  alias,
  toolName,
  input,
  prefix,
  sessionId,
}: ExecuteRegisteredPluginToolProps): Promise<string> {
  const plugin = byAlias.get(alias);
  const ctx = contextByAlias.get(alias);
  const definition = plugin?.aiDefinition;

  if (!plugin || !ctx || !definition) {
    throw new Error(`Plugin tool target is unavailable: ${alias}`);
  }

  const parsed = definition.toolCallSchema.safeParse({
    ...input,
    type: toolName,
  });

  if (!parsed.success) {
    throw new Error(
      `Invalid input for ${alias}.${toolName}: ${parsed.error.message}`,
    );
  }

  const db = definition.openDb();

  try {
    return await definition.executeTool({
      alias,
      prefix,
      call: parsed.data,
      db,
      agent: ctx.agent,
      pool: ctx.pool,
      masterPubkey: ctx.masterPubkey,
      getWotScore: ctx.getWotScore,
      sessionId: sessionId ?? null,
      notifications: ctx.notifications,
    });
  } finally {
    closeToolDatabase(db);
  }
}

export async function finalizePluginRegistration(): Promise<void> {
  capabilityRegistry.finalize();

  for (const [alias, relations] of capabilityRelationsByAlias) {
    for (const required of relations.requires) {
      if (capabilityRegistry.listProviders(required).length === 0) {
        log.warn(
          `Plugin ${alias} requires missing capability ${required.name}:v${required.version}`,
        );
      }
    }
  }

  for (const [alias, plugin] of byAlias) {
    const ctx = contextByAlias.get(alias);

    if (ctx && plugin.onReady) {
      await plugin.onReady(ctx);
    }
  }
}

export function getPluginByAlias(alias: string): BotPlugin | undefined {
  return byAlias.get(alias);
}

let stoppingPlugins: Promise<void> | null = null;

/** Reverse registration order lets later consumers stop first; hooks have a deadline. */
export function stopRegisteredPlugins(): Promise<void> {
  stoppingPlugins ??= (async () => {
    for (const plugin of [...byAlias.values()].reverse()) {
      if (!plugin.onStop) {
        continue;
      }

      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        await Promise.race([
          Promise.resolve().then(() => plugin.onStop!()),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Plugin shutdown timed out')),
              5_000,
            );
          }),
        ]);
      } catch (error) {
        log.warn(
          `Plugin ${plugin.identity.alias} shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timer);
      }
    }
  })();

  return stoppingPlugins;
}

export function getPluginPaymentApp(alias: string): PaymentApp | null {
  return paymentAppByAlias.get(alias) ?? null;
}

export function listRegisteredPlugins(): BotPlugin[] {
  return [...byAlias.values()].sort((a, b) =>
    a.identity.alias.localeCompare(b.identity.alias),
  );
}

export function getRegisteredPluginAliases(): string[] {
  return [...byAlias.keys()].sort();
}

export async function dispatchPluginCommand(
  cmd: string,
  args: string[],
  context: PluginInvocationContext,
): Promise<WebHandlerResult | null> {
  const plugin = byAlias.get(cmd);

  if (!plugin) {
    return null;
  }

  return plugin.handler(args, context);
}

export function getPluginHelpTexts(prefix: string): string | null {
  if (byAlias.size === 0) {
    return null;
  }

  const sections = [...byAlias.entries()].map(([alias, plugin]) => {
    const { name, version, description } = plugin.identity;
    const header = ` ▸ ${alias} (${name}) v${version}`;
    const descLine = description ? `\n   ${description}` : '';
    const helpLines = plugin.helpText(alias, prefix).join('\n');

    return `\n${header}${descLine}\n\n${helpLines}\n`;
  });

  if (sections.length === 0) {
    return 'No plugins registered to help text';
  }

  return `\n---------------\nPlugin Commands\n---------------${sections.join('')}`;
}
