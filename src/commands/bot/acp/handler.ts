import { listPluginAcpProfiles } from '@src/backends/acp';
import {
  listAcpProfileViews,
  removeOrResetCoreAcpProfile,
  saveCoreAcpProfile,
  syncBuiltinAcpProfiles,
  toggleCoreAcpProfile,
} from '@src/backends/acp-profiles';
import type { RouteCommandContext } from '@src/commands/dispatch';
import type { WebHandlerResult } from '@src/web/ui-schema';

import {
  renderBotAcpText,
  type BotAcpNotice,
  type BotAcpViewData,
} from './renderers/text';
import { renderBotAcpWeb } from './renderers/web';

function payloadRecord(
  payload: unknown,
  key: 'arguments' | 'options',
): Record<string, unknown> {
  if (payload === null || typeof payload !== 'object') {
    return {};
  }

  const value = (payload as Record<string, unknown>)[key];

  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function argumentFlag(args: string[], flag: string): string | null {
  const index = args.findIndex(
    (arg) => arg === flag || arg.startsWith(`${flag}=`),
  );

  if (index < 0) {
    return null;
  }

  const token = args[index]!;

  if (token.startsWith(`${flag}=`)) {
    return token.slice(flag.length + 1);
  }

  const next = args[index + 1];

  return next !== undefined && !next.startsWith('--') ? next : '';
}

type StringOptionProps = {
  options: Record<string, unknown>;
  args: string[];
  name: string;
  flag: string;
};

function stringOption({
  options,
  args,
  name,
  flag,
}: StringOptionProps): string {
  const payloadValue = options[name];

  if (typeof payloadValue === 'string') {
    return payloadValue;
  }

  return argumentFlag(args, flag) ?? '';
}

type BooleanOptionProps = {
  options: Record<string, unknown>;
  args: string[];
  name: string;
  flag: string;
  fallback: boolean;
};

function booleanOption({
  options,
  args,
  name,
  flag,
  fallback,
}: BooleanOptionProps): boolean {
  const payloadValue = options[name];

  if (typeof payloadValue === 'boolean') {
    return payloadValue;
  }

  if (typeof payloadValue === 'string') {
    if (payloadValue.toLowerCase() === 'true') {
      return true;
    }

    if (payloadValue.toLowerCase() === 'false') {
      return false;
    }
  }

  const noFlag = flag.startsWith('--') ? `--no-${flag.slice(2)}` : null;

  if (noFlag && args.includes(noFlag)) {
    return false;
  }

  const raw = argumentFlag(args, flag);

  if (raw === null) {
    return fallback;
  }

  if (raw === '' || raw.toLowerCase() === 'true') {
    return true;
  }

  if (raw.toLowerCase() === 'false') {
    return false;
  }

  throw new Error(`${flag} expects true or false.`);
}

function buildViewData({
  ctx,
  notice,
}: {
  ctx: RouteCommandContext;
  notice: BotAcpNotice | null;
}): BotAcpViewData {
  return {
    profiles: listAcpProfileViews({
      db: ctx.seenDb,
      pluginProviders: listPluginAcpProfiles(),
    }),
    notice,
  };
}

function renderResult({
  ctx,
  notice,
}: {
  ctx: RouteCommandContext;
  notice: BotAcpNotice | null;
}): WebHandlerResult {
  const data = buildViewData({ ctx, notice });

  if (ctx.source === 'web') {
    return renderBotAcpWeb(data);
  }

  return renderBotAcpText({ data, prefix: ctx.prefix });
}

export async function handleBotAcp(
  ctx: RouteCommandContext,
): Promise<WebHandlerResult> {
  const db = ctx.seenDb;
  const subArgs = ctx.args.slice(1);
  const webArgs = payloadRecord(ctx.jsonPayload, 'arguments');
  const webOptions = payloadRecord(ctx.jsonPayload, 'options');

  const rawAction =
    typeof webArgs.action === 'string' && webArgs.action.trim().length > 0
      ? webArgs.action.trim().toLowerCase()
      : ((subArgs[0]?.startsWith('--') ? 'list' : subArgs[0]?.toLowerCase()) ??
        'list');

  const rawTarget =
    typeof webArgs.target === 'string' && webArgs.target.trim().length > 0
      ? webArgs.target.trim()
      : subArgs[1] && !subArgs[1].startsWith('--')
        ? subArgs[1].trim()
        : '';

  try {
    if (rawAction === 'list') {
      return renderResult({ ctx, notice: null });
    }

    if (rawAction === 'scan' || rawAction === 'rescan') {
      const result = syncBuiltinAcpProfiles(db);

      const summary =
        result.detected.length > 0
          ? `Scanned ${result.total} presets: ${result.detected.length} detected (${result.detected.join(', ')}).`
          : `Scanned ${result.total} presets: none detected on PATH.`;

      return renderResult({
        ctx,
        notice: { tone: 'info', text: summary },
      });
    }

    if (
      rawAction === 'toggle' ||
      rawAction === 'enable' ||
      rawAction === 'disable'
    ) {
      if (!rawTarget) {
        throw new Error(`Usage: ${ctx.prefix}bot acp ${rawAction} <alias>`);
      }

      const desired =
        rawAction === 'enable' ? true : rawAction === 'disable' ? false : null;

      const updated = toggleCoreAcpProfile({
        db,
        alias: rawTarget,
        enabled: desired,
      });

      return renderResult({
        ctx,
        notice: {
          tone: 'success',
          text: `${updated.enabled ? 'Enabled' : 'Disabled'} ${updated.title} (${updated.alias}).`,
        },
      });
    }

    if (rawAction === 'save' || rawAction === 'add' || rawAction === 'edit') {
      const alias =
        stringOption({
          options: webOptions,
          args: subArgs,
          name: 'alias',
          flag: '--alias',
        }) || rawTarget;

      if (!alias) {
        throw new Error('Alias is required.');
      }

      const title = stringOption({
        options: webOptions,
        args: subArgs,
        name: 'title',
        flag: '--title',
      });

      const executable = stringOption({
        options: webOptions,
        args: subArgs,
        name: 'executable',
        flag: '--executable',
      });

      const argsText = stringOption({
        options: webOptions,
        args: subArgs,
        name: 'args',
        flag: '--args',
      });

      const enabled = booleanOption({
        options: webOptions,
        args: subArgs,
        name: 'enabled',
        flag: '--enabled',
        fallback: true,
      });

      const saved = saveCoreAcpProfile({
        db,
        alias,
        title,
        executable,
        argsText,
        enabled,
      });

      return renderResult({
        ctx,
        notice: {
          tone: 'success',
          text: `Saved ${saved.title} (${saved.alias}).`,
        },
      });
    }

    if (
      rawAction === 'remove' ||
      rawAction === 'delete' ||
      rawAction === 'reset'
    ) {
      if (!rawTarget) {
        throw new Error(`Usage: ${ctx.prefix}bot acp ${rawAction} <alias>`);
      }

      const result = removeOrResetCoreAcpProfile({ db, alias: rawTarget });

      return renderResult({
        ctx,
        notice: {
          tone: 'info',
          text:
            result.action === 'removed'
              ? `Removed ${result.title} (${result.alias}).`
              : `Reset ${result.title} (${result.alias}) to preset defaults.`,
        },
      });
    }

    throw new Error(
      `Unknown ACP action "${rawAction}". Use list, scan, save, toggle, enable, disable, remove, or reset.`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (ctx.source === 'web') {
      return renderResult({
        ctx,
        notice: { tone: 'danger', text: message },
      });
    }

    return `ACP profile error: ${message}`;
  }
}
