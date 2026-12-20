import { z } from 'zod';

import { listAcpProfiles } from '@src/backends/acp';
import { getAcpSession } from '@src/backends/acp-sessions';
import type { CoreUpdateSnapshot } from '@src/core/update-check';
import {
  LintingSchema,
  WorkspaceTargetSchema,
  getLinting,
  getState,
  getWorkspaceTarget,
  STATE_CURRENT_SESSION,
  webSessionStateKey,
  type CoreDb,
} from '@src/db';
import { createRepresentationSchema } from '@src/system/representation';

export type StatusProps = {
  botRelayUrls: string[];
  seenDb: CoreDb;
  version: string;
  coreUpdate: CoreUpdateSnapshot | null;
  dmBotRoot: string;
  parentOfBotRoot: string;
  attachUrl: string | null;
  sessionId: string | null;
};

const BotStatusAcpProfileSchema = z.object({
  alias: z.string().min(1),
  title: z.string().min(1),
  active: z.boolean(),
});

export const BotStatusDataSchema = z.object({
  backend: z.enum(['opencode', 'acp']),
  backendLabel: z.string().min(1),
  acpProfiles: z.array(BotStatusAcpProfileSchema),
  version: z.string().min(1),
  coreUpdate: z.any().nullable(),
  linting: LintingSchema,
  workspace: WorkspaceTargetSchema,
  botRelayUrls: z.array(z.string()),
  sessionId: z.string().nullable(),
  opencodeServeUrl: z.string().nullable(),
});

export const BotStatusRepresentationSchema = createRepresentationSchema(
  BotStatusDataSchema,
).extend({ kind: z.literal('bot.status') });
export type BotStatusRepresentation = z.infer<
  typeof BotStatusRepresentationSchema
>;
export type BotStatusData = z.infer<typeof BotStatusDataSchema>;

export function buildBotStatusData(props: StatusProps): BotStatusData {
  const workspace = getWorkspaceTarget(props.seenDb);

  const activeSessionId =
    props.sessionId ??
    getState(props.seenDb, webSessionStateKey(workspace)) ??
    getState(props.seenDb, STATE_CURRENT_SESSION);

  const activeAcp = activeSessionId
    ? getAcpSession({ db: props.seenDb, id: activeSessionId, workspace })
    : null;

  const providers = listAcpProfiles();

  const acpProfiles = providers.map(({ providerId, source }) => ({
    alias: source.alias,
    title: source.title,
    active: activeAcp?.providerId === providerId,
  }));

  const activeAcpTitle = activeAcp
    ? (providers.find(({ providerId }) => providerId === activeAcp.providerId)
        ?.source.title ?? 'profile unavailable')
    : null;

  return {
    backend: activeAcp ? 'acp' : 'opencode',
    backendLabel: activeAcp ? `ACP · ${activeAcpTitle}` : 'OpenCode',
    acpProfiles,
    version: props.version,
    coreUpdate: props.coreUpdate,
    linting: getLinting(props.seenDb),
    workspace,
    botRelayUrls: props.botRelayUrls,
    sessionId: activeSessionId,
    opencodeServeUrl: props.attachUrl,
  };
}

export function createBotStatusRepresentation(
  props: StatusProps,
): BotStatusRepresentation {
  return {
    kind: 'bot.status',
    version: 1,
    meta: { command: 'bot', subcommand: 'status' },
    data: buildBotStatusData(props),
  };
}
