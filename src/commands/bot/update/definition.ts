import type { SubcommandDefinition } from '@src/system/command-definition';

export function getBotUpdateSubcommandDefinition(
  prefix: string,
): SubcommandDefinition {
  const p = prefix;

  return {
    name: 'update',
    summary:
      'Update AppWeaver, install locked dependencies, build the UI, and restart.',
    aliases: [],
    arguments: [],
    options: [],
    examples: [`${p}bot update`],
    webExecutionMode: 'runnable_default',
  };
}
