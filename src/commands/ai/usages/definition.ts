import type { SubcommandDefinition } from '@src/system/command-definition';

export function getAiUsagesSubcommandDefinition(
  prefix: string,
): SubcommandDefinition {
  const p = prefix;

  return {
    name: 'usages',
    summary:
      'Show subscription usage and rate limits for the active AI model (ChatGPT via OpenCode, Antigravity quotas in agy sessions).',
    aliases: ['usage'],
    arguments: [],
    options: [],
    examples: [`${p}ai usages`],
    webWidget: {
      placement: 'fixed',
      surface: 'modal',
      modalTitle: 'AI Usage',
    },
  };
}
