import {
  formatAcpArgsText,
  type AcpProfileView,
} from '@src/backends/acp-profiles';
import type { WebAction, WebNode, WebNodeRoot } from '@src/web/ui-schema';
import { row, stack, textBlock, textNode } from '@src/web/widgets';

import type { BotAcpViewData } from './text';

const ADD_REVEAL_ID = 'bot-acp-add';

function editRevealId(alias: string): string {
  return `bot-acp-edit:${alias}`;
}

type AcpCommandActionProps = {
  action: string;
  target: string | null;
  options: Record<string, unknown>;
  pendingLabel: string | null;
};

function acpCommandAction({
  action,
  target,
  options,
  pendingLabel,
}: AcpCommandActionProps): WebAction {
  return {
    type: 'command',
    command: 'bot',
    subcommand: 'acp',
    arguments: {
      action,
      ...(target ? { target } : {}),
    },
    options,
    recordInTimeline: false,
    ...(pendingLabel
      ? { pendingUi: { presentation: 'widget', label: pendingLabel } }
      : {}),
  };
}

function fieldLabel(label: string): WebNode {
  return {
    type: 'element',
    tag: 'text',
    props: { className: 'bot-acp-field-label', tone: 'muted' },
    children: [textNode(label)],
  };
}

type ProfileFormProps = {
  revealId: string;
  profile: AcpProfileView | null;
};

function profileForm({ revealId, profile }: ProfileFormProps): WebNode {
  const isEdit = profile !== null;

  const optionFields = isEdit
    ? ['title', 'executable', 'args', 'enabled']
    : ['alias', 'title', 'executable', 'args', 'enabled'];

  return {
    type: 'element',
    tag: 'form',
    props: {
      className: 'web-form web-form--stacked bot-acp-form',
      revealId,
      hiddenUntilRevealed: true,
      formOptionFieldNames: optionFields,
      action: acpCommandAction({
        action: 'save',
        target: null,
        options: isEdit ? { alias: profile.alias } : {},
        pendingLabel: 'Saving ACP profile…',
      }),
    },
    children: [
      ...(isEdit
        ? []
        : [
            fieldLabel('Alias'),
            {
              type: 'element' as const,
              tag: 'textField' as const,
              props: {
                formFieldName: 'alias',
                inputPlaceholder: 'my-agent',
                autoFocus: true as const,
              },
            },
          ]),
      fieldLabel('Title'),
      {
        type: 'element',
        tag: 'textField',
        props: {
          formFieldName: 'title',
          value: profile?.title ?? '',
          inputPlaceholder: 'My ACP Agent',
        },
      },
      fieldLabel('Executable (absolute path or command on PATH)'),
      {
        type: 'element',
        tag: 'textField',
        props: {
          formFieldName: 'executable',
          value: profile?.executable ?? '',
          inputPlaceholder: '/usr/local/bin/agent or npx',
          ...(isEdit ? { autoFocus: true } : {}),
        },
      },
      fieldLabel('Arguments (space-separated, quotes supported)'),
      {
        type: 'element',
        tag: 'textField',
        props: {
          formFieldName: 'args',
          value: profile ? formatAcpArgsText(profile.args) : 'acp',
          inputPlaceholder: 'acp',
        },
      },
      {
        type: 'element',
        tag: 'row',
        props: { gap: 'sm', itemAlign: 'center' },
        children: [
          {
            type: 'element',
            tag: 'checkbox',
            props: {
              formFieldName: 'enabled',
              checked: profile
                ? profile.ready
                  ? profile.enabled
                  : true
                : true,
              value: 'true',
              className: 'web-checkbox web-checkbox--retro',
            },
          },
          {
            type: 'element',
            tag: 'text',
            children: [textNode('Enabled')],
          },
        ],
      },
      {
        type: 'element',
        tag: 'row',
        props: { className: 'bot-acp-form-actions', gap: 'sm' },
        children: [
          {
            type: 'element',
            tag: 'button',
            props: {
              label: isEdit ? 'Save' : 'Add profile',
              htmlType: 'submit',
              className: 'web-button',
            },
          },
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Cancel',
              className: 'web-button',
              action: { type: 'hideReveal', targetId: revealId },
            },
          },
        ],
      },
    ],
  };
}

function profileRow(profile: AcpProfileView): WebNode {
  const isPlugin = profile.source === 'plugin';
  const revealId = editRevealId(profile.alias);

  const statusTone =
    profile.status === 'ready'
      ? 'success'
      : profile.status === 'disabled'
        ? 'muted'
        : 'muted';

  const statusLabel =
    profile.status === 'ready'
      ? 'ready'
      : profile.status === 'disabled'
        ? 'disabled'
        : 'not found';

  const sourceBadge =
    profile.source === 'custom'
      ? 'custom'
      : profile.source === 'plugin'
        ? 'plugin'
        : null;

  const commandSummary = profile.executable
    ? `${profile.executable}${profile.args.length > 0 ? ` ${formatAcpArgsText(profile.args)}` : ''}`
    : (profile.installHint ?? 'Not configured');

  const actions: WebNode[] = [];

  if (profile.status === 'ready') {
    actions.push({
      type: 'element',
      tag: 'button',
      props: {
        label: 'Start chat',
        className: 'web-button web-button--link bot-acp-action-link',
        action: {
          type: 'command',
          command: 'bot',
          subcommand: 'backend',
          arguments: { backend: 'acp', profile: profile.alias },
          options: {},
        },
      },
    });
  }

  if (!isPlugin) {
    actions.push({
      type: 'element',
      tag: 'button',
      props: {
        label: 'Edit',
        className: 'web-button web-button--link bot-acp-action-link',
        action: { type: 'toggleReveal', targetId: revealId },
      },
    });
  }

  if (profile.source === 'custom') {
    actions.push({
      type: 'element',
      tag: 'button',
      props: {
        label: 'Remove',
        className: 'web-button web-button--link bot-acp-action-danger',
        action: acpCommandAction({
          action: 'remove',
          target: profile.alias,
          options: {},
          pendingLabel: `Removing ${profile.alias}…`,
        }),
      },
    });
  } else if (profile.source === 'builtin' && profile.userModified) {
    actions.push({
      type: 'element',
      tag: 'button',
      props: {
        label: 'Reset',
        className: 'web-button web-button--link bot-acp-action-muted',
        action: acpCommandAction({
          action: 'reset',
          target: profile.alias,
          options: {},
          pendingLabel: `Resetting ${profile.alias}…`,
        }),
      },
    });
  }

  const canToggle = !isPlugin && profile.ready;

  const headerLine = row(
    [
      {
        type: 'element',
        tag: 'checkbox',
        props: {
          checked: profile.enabled && profile.ready,
          disabled: !canToggle,
          className: 'web-checkbox web-checkbox--retro',
          ...(canToggle
            ? {
                action: acpCommandAction({
                  action: 'toggle',
                  target: profile.alias,
                  options: {},
                  pendingLabel: null,
                }),
              }
            : {}),
        },
      },
      {
        type: 'element',
        tag: 'text',
        props: {
          weight: 'semibold',
          className: 'bot-acp-title',
          ...(profile.status === 'missing' ? { tone: 'muted' } : {}),
        },
        children: [textNode(profile.title)],
      },
      {
        type: 'element',
        tag: 'text',
        props: { tone: 'muted', className: 'bot-acp-alias' },
        children: [textNode(profile.alias)],
      },
      ...(sourceBadge
        ? [
            {
              type: 'element' as const,
              tag: 'text' as const,
              props: { tone: 'muted' as const, className: 'bot-acp-source' },
              children: [textNode(`[${sourceBadge}]`)],
            },
          ]
        : []),
      {
        type: 'element',
        tag: 'text',
        props: { tone: statusTone, className: 'bot-acp-status' },
        children: [textNode(statusLabel)],
      },
      {
        type: 'element',
        tag: 'row',
        props: { className: 'bot-acp-row-actions', gap: 'sm' },
        children: actions,
      },
    ],
    'sm',
  );

  const subLine: WebNode = {
    type: 'element',
    tag: 'text',
    props: {
      tone: 'muted',
      className: 'bot-acp-command',
    },
    children: [textNode(commandSummary)],
  };

  return {
    type: 'element',
    tag: 'stack',
    props: {
      gap: 'xs',
      className: `bot-acp-row${profile.status === 'missing' ? ' bot-acp-row--missing' : ''}`,
    },
    children: [
      headerLine,
      subLine,
      ...(!isPlugin ? [profileForm({ revealId, profile })] : []),
    ],
  };
}

export function renderBotAcpWeb(data: BotAcpViewData): WebNodeRoot {
  const readyCount = data.profiles.filter((p) => p.status === 'ready').length;

  const missingCount = data.profiles.filter(
    (p) => p.status === 'missing',
  ).length;

  const summaryParts = [
    `${readyCount} ready`,
    ...(missingCount > 0 ? [`${missingCount} not found`] : []),
  ];

  const headerRow: WebNode = {
    type: 'element',
    tag: 'row',
    props: { className: 'bot-acp-header', gap: 'sm', itemAlign: 'center' },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { weight: 'semibold', className: 'bot-acp-heading' },
        children: [textNode(`ACP profiles · ${summaryParts.join(' · ')}`)],
      },
      {
        type: 'element',
        tag: 'row',
        props: { className: 'bot-acp-header-actions', gap: 'sm' },
        children: [
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Rescan',
              className: 'web-button',
              action: acpCommandAction({
                action: 'scan',
                target: null,
                options: {},
                pendingLabel: 'Scanning host for ACP CLIs…',
              }),
            },
          },
          {
            type: 'element',
            tag: 'button',
            props: {
              label: '+ Add',
              className: 'web-button',
              action: { type: 'toggleReveal', targetId: ADD_REVEAL_ID },
            },
          },
        ],
      },
    ],
  };

  const children: WebNode[] = [headerRow];

  if (data.notice) {
    children.push(textBlock(data.notice.text, data.notice.tone));
  }

  children.push(profileForm({ revealId: ADD_REVEAL_ID, profile: null }));

  for (const profile of data.profiles) {
    children.push(profileRow(profile));
  }

  children.push(
    textBlock(
      'Multiple ACP profiles can be enabled at once — each chat session runs its own agent subprocess.',
      'muted',
    ),
  );

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'bot', subcommand: 'acp' },
    stylesheets: [
      {
        id: 'bot-acp-profiles',
        cssText: `
          .bot-acp-header {
            justify-content: space-between;
            flex-wrap: wrap;
            padding: 0.25rem 0.45rem;
          }

          .bot-acp-header-actions {
            margin-left: auto;
          }

          .bot-acp-row {
            padding: 0.35rem 0.45rem;
          }

          .bot-acp-row:nth-of-type(even) {
            background: rgba(255, 255, 255, 0.05);
          }

          .bot-acp-row--missing .bot-acp-command {
            opacity: 0.78;
          }

          .bot-acp-row > .web-row {
            align-items: center;
            flex-wrap: wrap;
          }

          .bot-acp-alias,
          .bot-acp-source,
          .bot-acp-status {
            font-size: 0.85em;
          }

          .bot-acp-row-actions {
            margin-left: auto;
            align-items: center;
          }

          .bot-acp-action-link {
            color: var(--color-accent);
            opacity: 1;
            margin-right: 0;
            white-space: nowrap;
          }

          .bot-acp-action-muted {
            color: var(--color-muted);
            opacity: 1;
            margin-right: 0;
            white-space: nowrap;
          }

          .bot-acp-action-danger {
            color: var(--color-danger, #ff6b6b);
            opacity: 1;
            margin-right: 0;
            white-space: nowrap;
          }

          .bot-acp-command {
            padding-left: 1.5rem;
            font-size: 0.85em;
            overflow-wrap: anywhere;
          }

          .bot-acp-form {
            margin-top: 0.35rem;
            padding: 0.45rem 0.55rem;
            background: rgba(255, 255, 255, 0.04);
            border-left: 2px solid var(--color-warning);
            gap: 0.35rem;
          }

          .bot-acp-field-label {
            font-size: 0.82em;
          }

          .bot-acp-form-actions {
            margin-top: 0.2rem;
          }
        `.trim(),
      },
    ],
    tree: stack(children, 'xs'),
  };
}
