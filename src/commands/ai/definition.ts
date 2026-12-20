// ---------------------------------------------------------------------------
// src/commands/ai/definition.ts — CommandDefinition for ai
// ---------------------------------------------------------------------------

import { createHelpSubcommandDefinition } from '@src/commands/help/command';
import type { CommandDefinition } from '@src/system/command-definition';

import { getAiModelSubcommandDefinition } from './model/definition';
import {
  getAiFavoriteSubcommandDefinition,
  getAiRecentLimitSubcommandDefinition,
  getAiUnfavoriteSubcommandDefinition,
} from './model-source-definitions';
import { getAiModelsSubcommandDefinition } from './models/definition';
import { getAiUsagesSubcommandDefinition } from './usages/definition';

type GetAiCommandDefinitionProps = {
  prefix: string;
};

export function getAiCommandDefinition({
  prefix,
}: GetAiCommandDefinitionProps): CommandDefinition {
  const p = prefix;

  return {
    name: 'ai',
    summary: 'Select and inspect models from the active model source.',
    aliases: [],
    subcommands: [
      createHelpSubcommandDefinition(prefix, 'ai', {
        topicArgSummary:
          'Optional: btw, source, model, models, option, usages, favorite, unfavorite, recent-limit.',
        exampleTopics: ['btw', 'source', 'model', 'models', 'option', 'usages'],
      }),
      {
        name: 'btw',
        summary:
          'Fork the current session into a side modal to ask a follow-up.',
        aliases: [],
        arguments: [
          {
            name: 'question',
            summary: 'Optional initial question to ask in the forked session',
            kind: 'string',
            required: false,
            variadic: true,
          },
        ],
        options: [],
        examples: [`${p}ai btw`, `${p}ai btw why did that step fail?`],
      },
      {
        name: 'source',
        summary:
          'Show installed model sources or activate one for this workspace.',
        aliases: [],
        arguments: [
          {
            name: 'source',
            summary: 'Model source alias (core, ppq) or provider ID',
            kind: 'string',
            required: false,
            variadic: false,
          },
        ],
        options: [],
        examples: [`${p}ai source`, `${p}ai source ppq`, `${p}ai source core`],
      },
      getAiModelSubcommandDefinition(p),
      getAiModelsSubcommandDefinition(p),
      {
        name: 'option',
        summary:
          'Inspect or set an ACP session option such as thinking effort or mode.',
        aliases: [],
        arguments: [
          {
            name: 'option',
            summary: 'Option ID or category (e.g. thought_level, mode)',
            kind: 'string',
            required: false,
            variadic: false,
          },
          {
            name: 'value',
            summary: 'Option value to select',
            kind: 'string',
            required: false,
            variadic: false,
          },
        ],
        options: [],
        examples: [
          `${p}ai option`,
          `${p}ai option thought_level high`,
          `${p}ai option mode plan`,
        ],
      },
      getAiUsagesSubcommandDefinition(p),
      getAiFavoriteSubcommandDefinition(),
      getAiUnfavoriteSubcommandDefinition(),
      getAiRecentLimitSubcommandDefinition(),
      {
        name: 'runtime',
        summary:
          'Inspect or recover a managed OpenCode configuration transition.',
        aliases: [],
        arguments: [
          {
            name: 'action',
            summary: 'status, cancel, retry, or force-restart',
            kind: 'string',
            required: false,
            variadic: false,
          },
        ],
        options: [],
        examples: [`${p}ai runtime status`, `${p}ai runtime retry`],
      },
    ],
  };
}
