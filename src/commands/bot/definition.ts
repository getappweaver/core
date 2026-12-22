// ---------------------------------------------------------------------------
// src/commands/bot/definition.ts — CommandDefinition for bot (shell / workspace / lifecycle)
// ---------------------------------------------------------------------------

import { createHelpSubcommandDefinition } from '@src/commands/help/command';
import type { CommandDefinition } from '@src/system/command-definition';

import { getBotAcpSubcommandDefinition } from './acp/definition';
import { getBotBackendSubcommandDefinition } from './backend-definition';
import { getBotIdentitySubcommandDefinition } from './identity/definition';
import { getBotInferenceKeySubcommandDefinition } from './inference-key/definition';
import { getBotLintSubcommandDefinition } from './lint/definition';
import { getBotLogSubcommandDefinition } from './log/definition';
import { getBotPingSubcommandDefinition } from './ping/definition';
import { getBotPushSubcommandDefinition } from './push/definition';
import { getBotReadySubcommandDefinition } from './ready/definition';
import { getBotRestartSubcommandDefinition } from './restart/definition';
import { getBotStatusSubcommandDefinition } from './status/definition';
import { getBotUpdateSubcommandDefinition } from './update/definition';
import { getBotUpdateCheckSubcommandDefinition } from './update-check/definition';
import { getBotVersionSubcommandDefinition } from './version/definition';
import { getBotWorkspaceSubcommandDefinition } from './workspace/definition';

type GetBotCommandDefinitionProps = {
  prefix: string;
};

export function getBotCommandDefinition({
  prefix,
}: GetBotCommandDefinitionProps): CommandDefinition {
  const p = prefix;

  return {
    name: 'bot',
    summary:
      'Bot status, identity, workspace, lint, logging, ready DM, Web Push test, and watch restart.',
    aliases: [],
    subcommands: [
      createHelpSubcommandDefinition(prefix, 'bot', {
        topicArgSummary:
          'Optional subcommand: status, workspace, lint, log, ready, restart, …',
        exampleTopics: ['workspace', 'lint', 'restart'],
      }),
      getBotStatusSubcommandDefinition(p),
      getBotBackendSubcommandDefinition(p),
      getBotAcpSubcommandDefinition(p),
      getBotUpdateCheckSubcommandDefinition(p),
      getBotUpdateSubcommandDefinition(p),
      getBotVersionSubcommandDefinition(p),
      getBotPingSubcommandDefinition(p),
      getBotIdentitySubcommandDefinition(p),
      getBotInferenceKeySubcommandDefinition(p),
      getBotWorkspaceSubcommandDefinition(p),
      getBotLintSubcommandDefinition(p),
      getBotLogSubcommandDefinition(p),
      getBotReadySubcommandDefinition(p),
      getBotPushSubcommandDefinition(p),
      getBotRestartSubcommandDefinition(p),
    ],
  };
}
