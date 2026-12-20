import { forkAcpSession, getAcpSession } from '@src/backends/acp-sessions';
import { opencodeRuntimeController } from '@src/backends/opencode-runtime-controller';
import { forkOpencodeSdkSession } from '@src/backends/opencode-sdk';
import { createModelSourceCoordinator } from '@src/core/model-source';
import {
  getSessionModelSelection,
  getWorkspaceTarget,
  setSessionModelSelection,
} from '@src/db';
import {
  assertWebSession,
  getAppWeaverSessionTitle,
  insertForkedOpencodeSession,
} from '@src/session';
import { notifySessionTitleUpdated } from '@src/session-title-notifications';
import { insertTimelineEvent } from '@src/timeline/db';

import type { WebRouteContext } from './routes';

export type ForkWebSessionProps = {
  ctx: WebRouteContext;
  parentSessionId: string;
  title: string | null;
};

export type ForkWebSessionResult = {
  sessionId: string;
  parentSessionId: string;
  title: string | null;
  backend: 'opencode' | 'acp';
};

function truncateTitle(text: string, maxChars: number): string {
  const normalized = text.trim().replace(/\s+/g, ' ');
  const chars = Array.from(normalized);

  if (chars.length <= maxChars) {
    return normalized;
  }

  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function buildDefaultForkTitle(parentTitle: string | null): string {
  if (!parentTitle?.trim()) {
    return 'btw fork';
  }

  return truncateTitle(`btw: ${parentTitle.trim()}`, 30);
}

export async function forkWebSession({
  ctx,
  parentSessionId,
  title,
}: ForkWebSessionProps): Promise<ForkWebSessionResult> {
  const db = ctx.seenDb;
  const workspace = getWorkspaceTarget(db);

  assertWebSession(db, parentSessionId, workspace);

  const cwd = workspace === 'appweaver' ? ctx.dmBotRoot : ctx.parentOfBotRoot;
  const parentTitle = getAppWeaverSessionTitle(db, parentSessionId);

  const resolvedTitle = title?.trim()
    ? truncateTitle(title, 30)
    : buildDefaultForkTitle(parentTitle);

  const acp = getAcpSession({ db, id: parentSessionId, workspace });
  let forkedSessionId: string;
  let backend: 'opencode' | 'acp';

  if (acp) {
    forkedSessionId = await forkAcpSession({
      db,
      parentSessionId,
      providerId: acp.providerId,
      nativeId: acp.nativeId,
      workspace,
      cwd,
      title: resolvedTitle,
    });

    backend = 'acp';
  } else {
    const coordinator = createModelSourceCoordinator(db);

    forkedSessionId = await opencodeRuntimeController.withPreparedRun({
      workspace,
      prepare: async () => {
        const selection =
          coordinator.getSessionRunSelection({ sessionId: parentSessionId }) ??
          undefined;

        return coordinator.prepareRun(workspace, 'opencode', selection);
      },
      run: () =>
        forkOpencodeSdkSession({
          sessionId: parentSessionId,
          cwd,
          messageId: null,
        }),
    });

    insertForkedOpencodeSession({
      db,
      sessionId: forkedSessionId,
      parentSessionId,
      workspace,
      title: resolvedTitle,
    });

    const parentSelection = getSessionModelSelection(db, parentSessionId);

    if (parentSelection) {
      setSessionModelSelection({
        db,
        sessionId: forkedSessionId,
        providerId: parentSelection.providerId,
        modelId: parentSelection.modelId,
      });
    }

    backend = 'opencode';
  }

  const parentLabel =
    parentTitle?.trim() || `Session ${parentSessionId.slice(0, 8)}`;

  insertTimelineEvent(db, {
    timelineId: forkedSessionId,
    sessionId: forkedSessionId,
    source: 'web',
    kind: 'system',
    role: null,
    command: null,
    subcommand: null,
    subcommandTag: null,
    values: null,
    form: null,
    text: `Forked from ${parentLabel}`,
    web: null,
    clientView: null,
    prompt: null,
    requestId: null,
  });

  notifySessionTitleUpdated(db);

  return {
    sessionId: forkedSessionId,
    parentSessionId,
    title: resolvedTitle,
    backend,
  };
}
