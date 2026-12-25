import type { CommandDefinition } from '@src/system/command-definition';

import { createHelpSubcommandDefinition } from '../help/command';

export function getSupportCommandDefinition(prefix: string): CommandDefinition {
  return {
    name: 'support',
    summary: 'Open the public AppWeaver support chat.',
    aliases: [],
    subcommands: [
      {
        name: 'chat',
        summary: 'Open the public AppWeaver support room.',
        aliases: [],
        arguments: [],
        options: [],
        examples: [`${prefix}support chat`],
        webWidget: {
          placement: 'fixed',
          surface: 'modal',
          label: 'Support Chat',
          modalTitle: 'Support Chat',
        },
      },
      createHelpSubcommandDefinition(prefix, 'support', {
        topicArgSummary: 'Optional subcommand: chat.',
        exampleTopics: ['chat'],
      }),
    ],
  };
}
