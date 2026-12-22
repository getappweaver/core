import { listAcpProfiles } from '@src/backends/acp';
import { createAcpSession, getAcpSession } from '@src/backends/acp-sessions';
import { getState, getWorkspaceTarget, webSessionStateKey } from '@src/db';
import { createNewSession, setCurrentSession } from '@src/session';
import { notifySessionTitleUpdated } from '@src/session-title-notifications';

import type { BuiltinHandler } from '../dispatch';

export const handleBotBackend: BuiltinHandler = async (ctx) => {
  const { seenDb: db, prefix } = ctx;
  const [, requested, profile, ...extra] = ctx.args;
  const workspace = getWorkspaceTarget(db);

  const currentId =
    ctx.source === 'web'
      ? (ctx.sessionId ?? getState(db, webSessionStateKey(workspace)))
      : null;

  const current = currentId
    ? getAcpSession({ db, id: currentId, workspace })
    : null;

  const providers = listAcpProfiles();

  const choices = providers.map(
    ({ source }) => `${source.alias} — ${source.title}`,
  );

  if (!requested) {
    const title = providers.find(
      ({ providerId }) => providerId === current?.providerId,
    )?.source.title;

    return `Backend: ${current ? `ACP · ${title ?? 'profile unavailable'}` : 'OpenCode'}\nACP profiles: ${choices.join(', ') || `none configured (run ${prefix}bot acp)`}`;
  }

  if (
    extra.length ||
    !['opencode', 'acp'].includes(requested) ||
    (requested === 'opencode' && profile)
  ) {
    return `Usage: ${prefix}bot backend [opencode | acp [profile]]`;
  }

  if (ctx.source !== 'web') {
    return 'Switch backends from an authenticated AppWeaver web chat.';
  }

  if (requested === 'opencode') {
    if (!current) {
      return 'Already using OpenCode.';
    }

    const id = await createNewSession({
      db,
      backend: ctx.backend,
      cwd: ctx.cwd,
      workspace,
      selection: null,
    });

    if (
      workspace !== getWorkspaceTarget(db) ||
      !setCurrentSession(db, id, workspace, 'web')
    ) {
      return 'Workspace changed before the new session could be selected.';
    }

    notifySessionTitleUpdated(db);

    return 'Started a new OpenCode chat. Open it from Recent sessions if the current tab is pinned.';
  }

  const matches = profile
    ? providers.filter(({ source }) => source.alias === profile)
    : providers;

  const selected = matches.length === 1 ? matches[0] : null;

  if (!selected) {
    return choices.length
      ? `Choose an ACP profile with ${prefix}bot backend acp <profile>: ${choices.join(', ')}`
      : `No ACP profile is enabled. Run ${prefix}bot acp to configure one.`;
  }

  if (current?.providerId === selected.providerId) {
    return `Already using ACP · ${selected.source.title}.`;
  }

  const id = await createAcpSession({
    db,
    workspace,
    cwd: ctx.cwd,
    providerId: selected.providerId,
  });

  if (
    workspace !== getWorkspaceTarget(db) ||
    !setCurrentSession(db, id, workspace, 'web')
  ) {
    return 'Workspace changed before the new session could be selected.';
  }

  notifySessionTitleUpdated(db);

  return `Started a new ACP chat with ${selected.source.title}. Open it from Recent sessions if the current tab is pinned.`;
};
