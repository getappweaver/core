import type { SubcommandDefinition } from '@src/system/command-definition';

export function getPluginsInstallSubcommandDefinition(
  prefix: string,
): SubcommandDefinition {
  return {
    name: 'install',
    summary: 'Discover or install plugins from the Nostr plugin catalog.',
    aliases: ['list'],
    arguments: [
      {
        name: 'target',
        summary:
          'Plugin target to install, or capability:<name>:v<major> to filter discovery.',
        kind: 'string',
        required: false,
        variadic: false,
        choices: null,
      },
      {
        name: 'signedEvent',
        summary:
          'Signed purchase request or restoration challenge from the web signer.',
        kind: 'string',
        required: false,
        variadic: false,
        choices: null,
      },
    ],
    options: [
      ...['operation', 'identity', 'attempt', 'challenge'].map((name) => ({
        name,
        summary: `Purchase flow field: ${name}.`,
        flag: `--${name}`,
        shortFlag: null,
        kind: 'string' as const,
        required: false,
      })),
      {
        name: 'tag',
        summary: 'Filter catalog plugins by tag.',
        flag: '--tag',
        shortFlag: null,
        kind: 'string',
        required: false,
      },
      {
        name: 'catalogApp',
        summary:
          'View a catalog entry by Nostr repository address without installing it.',
        flag: '--catalog-app',
        shortFlag: null,
        kind: 'string',
        required: false,
      },
    ],
    examples: [
      `${prefix}plugins install`,
      `${prefix}plugins install appweaver-todo-plugin`,
      `${prefix}plugins install capability:scheduler:v1`,
    ],
    webWidget: {
      placement: 'header',
      surface: 'timeline_singleton',
      label: 'Plugins',
      modalTitle: 'Plugin installer',
      icon: '/src/commands/plugin-manager/install/renderers/plugins.svg',
      order: 15,
    },
  };
}
