// ---------------------------------------------------------------------------
// src/commands/ai/handler.ts — ai mode, backend, model, models, provider
// ---------------------------------------------------------------------------

import { getAcpSessionState, selectAcpConfigOption } from '@src/backends/acp';
import { getAcpSession } from '@src/backends/acp-sessions';
import { opencodeRuntimeController } from '@src/backends/opencode-runtime-controller';
import { createModelSourceCoordinator } from '@src/core/model-source';
import { getWorkspaceTarget, setRecentModelLimit } from '@src/db';

import { handleError, type BuiltinHandler } from '../dispatch';
import { renderBuiltinHelpText } from '../help/renderers/text';

import { renderAiCli } from './cli-representation';
import { handleAiModel } from './model/handler';
import { handleAiModels } from './models/handler';
import { handleAiUsages } from './usages/handler';

export const handleAiRoot: BuiltinHandler = async (ctx) => {
  const p = ctx.prefix;
  const args = ctx.args;
  const sub = args[0]?.toLowerCase();

  if (sub === 'help') {
    const topic =
      args.length > 1 ? args.slice(1).join(' ').toLowerCase() : null;

    return renderBuiltinHelpText({
      prefix: p,
      root: 'ai',
      topic,
    });
  }

  if (!sub) {
    return `Usage: ${p}ai btw | source | model | models | option | usages | favorite | unfavorite | recent-limit | runtime — or ${p}ai help`;
  }

  if (sub === 'btw') {
    return 'Use /ai btw in authenticated AppWeaver web chat to fork the current session into a side modal.';
  }

  if (sub === 'source') {
    return handleError(async () => {
      const workspace = getWorkspaceTarget(ctx.seenDb);
      const coordinator = createModelSourceCoordinator(ctx.seenDb);
      const requested = args[1]?.trim();

      if (!requested) {
        const sources = await coordinator.listSources(
          workspace,
          null,
          ctx.sessionId,
        );

        return sources
          .map(
            (source) =>
              `${source.active ? '✓ ' : '  '}${source.title} (${source.alias})${source.health.status === 'healthy' ? '' : ` — ${source.health.message}`}`,
          )
          .join('\n');
      }

      const providerId = coordinator.resolveSourceId(requested);

      if (ctx.sessionId) {
        const snapshot = await coordinator.setActiveSourceForSession({
          workspaceTarget: workspace,
          sessionId: ctx.sessionId,
          providerId,
        });

        return `Active model source for this session: ${snapshot.state.title}.`;
      }

      const snapshot = await coordinator.setActiveSource(workspace, providerId);

      return `Active model source for ${workspace}: ${snapshot.state.title}.`;
    }, 'Failed to change model source');
  }

  if (sub === 'model') {
    return handleAiModel(ctx);
  }

  if (sub === 'option') {
    return handleError(async () => {
      const workspace = getWorkspaceTarget(ctx.seenDb);

      const acp = ctx.sessionId
        ? getAcpSession({ db: ctx.seenDb, id: ctx.sessionId, workspace })
        : null;

      if (!acp) {
        return 'Session options are only available in an ACP chat session.';
      }

      const binding = { ...acp, cwd: ctx.cwd };
      const optionId = args[1]?.trim() ?? '';
      const value = args.slice(2).join(' ').trim();

      if (!optionId) {
        const state = await getAcpSessionState(binding);

        const options = [state.thoughtLevel, state.mode].filter(
          (entry): entry is NonNullable<typeof entry> => entry !== null,
        );

        if (options.length === 0) {
          return 'This ACP session did not advertise thinking or mode options.';
        }

        return options
          .map(
            (opt) =>
              `${opt.label} (${opt.configId}): ${opt.currentLabel} [${opt.options.map((choice) => choice.id).join(', ')}]`,
          )
          .join('\n');
      }

      if (!value) {
        return `Usage: ${p}ai option <option> <value>`;
      }

      const updated = await selectAcpConfigOption({
        binding,
        configId: optionId,
        value,
      });

      return `Selected ACP ${updated.label}: ${updated.currentLabel}`;
    }, 'Failed to update ACP session option');
  }

  if (sub === 'models') {
    return handleError(async () => {
      const rep = await handleAiModels({
        seenDb: ctx.seenDb,
        dmBotRoot: ctx.dmBotRoot,
        attachUrl: ctx.attachUrl,
        sessionId: ctx.sessionId,
      });

      return renderAiCli(rep, { prefix: p });
    }, 'Failed to list models');
  }

  if (sub === 'usages' || sub === 'usage') {
    return handleAiUsages(ctx);
  }

  if (sub === 'favorite' || sub === 'unfavorite') {
    return handleError(async () => {
      const modelId = args[1]?.trim();

      if (!modelId) {
        return `Usage: ${p}ai ${sub} <model-id>`;
      }

      await (ctx.sessionId
        ? createModelSourceCoordinator(ctx.seenDb).setFavoriteForSession({
            workspaceTarget: getWorkspaceTarget(ctx.seenDb),
            backend: 'opencode',
            sessionId: ctx.sessionId,
            modelId,
            favorite: sub === 'favorite',
          })
        : createModelSourceCoordinator(ctx.seenDb).setFavorite(
            getWorkspaceTarget(ctx.seenDb),
            'opencode',
            modelId,
            sub === 'favorite',
          ));

      return `${sub === 'favorite' ? 'Favorited' : 'Unfavorited'} ${modelId}.`;
    }, 'Failed to update favorite');
  }

  if (sub === 'recent-limit') {
    return handleError(async () => {
      const limit = Number(args[1]);
      setRecentModelLimit(ctx.seenDb, getWorkspaceTarget(ctx.seenDb), limit);

      return `Recent model limit set to ${limit}.`;
    }, 'Failed to update recent model limit');
  }

  if (sub === 'runtime') {
    return handleError(async () => {
      const action = args[1]?.toLowerCase() ?? 'status';

      if (action === 'cancel') {
        return opencodeRuntimeController.cancelPending()
          ? 'OpenCode configuration transition cancellation requested.'
          : 'No cancellable OpenCode transition is pending.';
      }

      if (action === 'retry') {
        await opencodeRuntimeController.retry();

        return 'OpenCode configuration transition completed.';
      }

      if (action === 'force-restart') {
        await opencodeRuntimeController.forceRestart();

        return 'Managed OpenCode process restarted.';
      }

      if (action !== 'status') {
        return `Usage: ${p}ai runtime [status | cancel | retry | force-restart]`;
      }

      const status = opencodeRuntimeController.status();

      return `OpenCode: ${status.state}; active runs: ${status.activeRuns}; queued runs: ${status.queuedRuns}; pending transitions: ${status.pendingTransitions}${status.lastError ? `; ${status.lastError}` : ''}`;
    }, 'OpenCode runtime action failed');
  }

  return `Usage: ${p}ai btw | source | model | models | option | usages | favorite | unfavorite | recent-limit | runtime — or ${p}ai help`;
};
