import type { SubcommandDefinition } from '@src/system/command-definition';

export function getBotBackendSubcommandDefinition(
  prefix: string,
): SubcommandDefinition {
  return {
    name: 'backend',
    summary: 'List chat backends or start a fresh web chat on another backend.',
    aliases: [],
    arguments: [
      {
        name: 'backend',
        summary: 'opencode or acp',
        kind: 'string',
        required: false,
        variadic: false,
      },
      {
        name: 'profile',
        summary: 'Installed ACP profile alias',
        kind: 'string',
        required: false,
        variadic: false,
      },
    ],
    options: [],
    examples: [
      `${prefix}bot backend`,
      `${prefix}bot backend acp`,
      `${prefix}bot backend opencode`,
    ],
  };
}
