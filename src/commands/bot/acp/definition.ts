import type { SubcommandDefinition } from '@src/system/command-definition';

export function getBotAcpSubcommandDefinition(
  prefix: string,
): SubcommandDefinition {
  return {
    name: 'acp',
    summary:
      'Manage ACP agent profiles (auto-detected presets and custom CLIs).',
    details: [
      'Multiple ACP profiles can be enabled at the same time; each chat session runs its own agent subprocess.',
      'Auto-detects known ACP CLIs at startup and on rescan without overwriting your edits.',
    ],
    aliases: [],
    webExecutionMode: 'runnable_default',
    arguments: [
      {
        name: 'action',
        summary: 'list, scan, save, toggle, enable, disable, remove, or reset',
        kind: 'string',
        required: false,
        variadic: false,
      },
      {
        name: 'target',
        summary: 'Profile alias (for toggle, enable, disable, remove, reset)',
        kind: 'string',
        required: false,
        variadic: false,
      },
    ],
    options: [
      {
        name: 'alias',
        summary:
          'Profile alias (lowercase letters, digits, hyphens, underscores)',
        flag: '--alias',
        shortFlag: null,
        kind: 'string',
        required: false,
      },
      {
        name: 'title',
        summary: 'Display title for the ACP profile',
        flag: '--title',
        shortFlag: null,
        kind: 'string',
        required: false,
      },
      {
        name: 'executable',
        summary: 'Absolute executable path or command name on PATH',
        flag: '--executable',
        shortFlag: null,
        kind: 'string',
        required: false,
      },
      {
        name: 'args',
        summary: 'Launch arguments (space-separated, quotes supported)',
        flag: '--args',
        shortFlag: null,
        kind: 'string',
        required: false,
      },
      {
        name: 'enabled',
        summary: 'Whether the profile is enabled',
        flag: '--enabled',
        shortFlag: null,
        kind: 'boolean',
        required: false,
      },
    ],
    examples: [
      `${prefix}bot acp`,
      `${prefix}bot acp scan`,
      `${prefix}bot acp save --alias custom --title "My Agent" --executable /usr/local/bin/my-agent --args "acp"`,
      `${prefix}bot acp toggle agy`,
      `${prefix}bot acp remove custom`,
    ],
  };
}
