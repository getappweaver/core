import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import { buildActiveRuntimeContext } from '@src/backends/agent-runtime-context';
import { getMessageOutput } from '@src/backends/types';
import { createModelSourceCoordinator } from '@src/core/model-source';
import { createPluginAgentService } from '@src/core/plugin-agent';
import {
  deleteToolInvocationRule,
  getState,
  getWorkspaceInstructions,
  getWorkspaceTarget,
  listToolInvocationRules,
  resetWorkspaceInstructions,
  setWorkspaceInstructions,
  STATE_CURRENT_SESSION,
  type CoreDb,
  type ToolInvocationRule,
  type WorkspaceTarget,
  updateToolInvocationRulePattern,
  webSessionStateKey,
} from '@src/db';
import {
  deleteCustomSkill,
  getCustomSkill,
  listManagedSkills,
  normalizeCustomSkillName,
  setManagedSkillEnabled,
  upsertCustomSkill,
  type ManagedSkill,
} from '@src/skills/manager';
import { publishFragmentInvalidation } from '@src/web/fragment-invalidations';
import { registerWebFragment } from '@src/web/fragments';
import type {
  WebAction,
  WebHandlerResult,
  WebNode,
  WebNodeRoot,
} from '@src/web/ui-schema';
import { row, stack, textBlock, textNode } from '@src/web/widgets';

import { handleError, type BuiltinHandler } from '../dispatch';
import { renderBuiltinHelpText } from '../help/renderers/text';

const REFRESH = {
  command: 'skills',
  subcommand: 'manager',
  arguments: {},
  options: {},
  recordInTimeline: false,
} as const;

const REFRESH_SKILLS = {
  ...REFRESH,
  subcommand: 'list',
} as const;

const REFRESH_TOOL_INVOCATIONS = {
  ...REFRESH,
  subcommand: 'tool-invocations',
} as const;

type SkillSessionChoices = {
  choices: string[];
  choiceLabels: Record<string, string>;
};

type BuildSkillSessionChoicesProps = {
  db: CoreDb;
  workspace: WorkspaceTarget;
  currentSessionId: string | null;
};

type ResolveSkillReferenceTranscriptProps = {
  db: CoreDb;
  workspace: WorkspaceTarget;
  sessionSelector: string;
  currentSessionId: string | null;
};

type SkillReferenceTranscript = {
  sessionId: string;
  sessionLabel: string;
  transcript: string;
};

type BuildSkillLearnPromptProps = {
  skillName: string;
  instructions: string;
  currentDraftMarkdown: string;
  conversation: SkillDraftTurn[];
  reference: SkillReferenceTranscript | null;
};

type SkillDraftTurn = {
  role: 'user' | 'assistant';
  content: string;
};

type SkillDraftSession = {
  skillName: string;
  sessionSelector: string;
  messages: SkillDraftTurn[];
  draftMarkdown: string;
  dirty: boolean;
  revision: number;
  statusMessage: string | null;
  aiKey: string;
  aiRun: { id: string; controller: AbortController } | null;
  aiStatus: string | null;
  suggestion: { id: string; markdown: string } | null;
  modelSources: SkillSessionChoices | null;
  models: SkillSessionChoices | null;
  modelSourceId: string;
  catalogRequest: symbol | null;
};

type RenderSkillLearnCardProps = {
  draft: SkillDraftSession;
  savedSkill: { description: string; markdown: string } | null;
  sessionChoices: SkillSessionChoices;
};

const skillDraftSessions = new Map<string, SkillDraftSession>();
const WORKSPACE_MODEL_DEFAULT = ':default';
const SKILL_DRAFT_TIMEOUT_MS = 90_000;

function defaultSkillMarkdownTemplate(skillName: string): string {
  const title = skillName
    .replace(/^custom-/, '')
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

  return [
    '---',
    `name: ${skillName}`,
    `description: Reusable instructions and workflow for ${title || skillName}.`,
    '---',
    '',
    `# ${title || skillName}`,
    '',
    'Describe when to use this skill and the step-by-step instructions.',
  ].join('\n');
}

function getOrCreateSkillDraftSession(props: {
  workspace: WorkspaceTarget;
  skillName: string;
  existingMarkdown: string | null;
  sessionSelector: string | null;
  timelineId: string | null;
}): SkillDraftSession {
  const key = JSON.stringify([
    props.workspace,
    props.timelineId,
    props.skillName,
  ]);

  const existingDraft = skillDraftSessions.get(key);

  if (existingDraft) {
    if (props.sessionSelector) {
      existingDraft.sessionSelector = props.sessionSelector;
    }

    if (!existingDraft.dirty && props.existingMarkdown !== null) {
      existingDraft.draftMarkdown = props.existingMarkdown;
    }

    return existingDraft;
  }

  const created: SkillDraftSession = {
    skillName: props.skillName,
    sessionSelector: props.sessionSelector ?? 'current',
    messages: [],
    draftMarkdown:
      props.existingMarkdown ?? defaultSkillMarkdownTemplate(props.skillName),
    dirty: false,
    revision: 1,
    statusMessage: null,
    aiKey: `core:skill-studio:${crypto.randomUUID()}`,
    aiRun: null,
    aiStatus: null,
    suggestion: null,
    modelSources: null,
    models: null,
    modelSourceId: WORKSPACE_MODEL_DEFAULT,
    catalogRequest: null,
  };

  skillDraftSessions.set(key, created);

  return created;
}

function commandAction(subcommand: string): WebAction {
  return {
    type: 'command',
    command: 'skills',
    subcommand,
    arguments: {},
    options: {},
    refresh: REFRESH,
    recordInTimeline: false,
    pendingUi: { presentation: 'widget', label: 'Updating instructions...' },
  };
}

function toggleAction(skill: ManagedSkill): WebAction {
  return {
    type: 'command',
    command: 'skills',
    subcommand: 'set',
    arguments: {
      name: skill.name,
      status: skill.enabled ? 'disable' : 'enable',
    },
    options: {},
    refresh: REFRESH_SKILLS,
    recordInTimeline: false,
    pendingUi: { presentation: 'entity', label: 'Updating skill...' },
  };
}

function openLearnSkillTimelineAction(skillName: string | null): WebAction {
  return {
    type: 'command',
    command: 'skills',
    subcommand: 'learn',
    arguments: skillName ? { name: skillName } : {},
    options: { mode: 'open' },
    recordInTimeline: false,
    surface: 'timeline',
    pendingUi: { presentation: 'none' },
  };
}

function learnCardSubmitAction(
  skillName: string,
  mode: 'chat' | 'save' | 'discard' | 'catalog' | 'cancel' | 'apply',
): Extract<WebAction, { type: 'command' }> {
  return {
    type: 'command',
    command: 'skills',
    subcommand: 'learn',
    arguments: { name: skillName },
    options: { mode },
    recordInTimeline: false,
    pendingUi: { presentation: 'none' },
  };
}

function deleteCustomSkillAction(skillName: string): WebAction {
  return {
    type: 'command',
    command: 'skills',
    subcommand: 'delete-custom',
    arguments: { name: skillName },
    options: {},
    refresh: REFRESH_SKILLS,
    recordInTimeline: false,
    pendingUi: { presentation: 'entity', label: 'Deleting skill...' },
  };
}

function deleteToolInvocationAction(ruleId: string): WebAction {
  return {
    type: 'command',
    command: 'skills',
    subcommand: 'delete-tool-invocation',
    arguments: { ruleId },
    options: {},
    refresh: REFRESH_TOOL_INVOCATIONS,
    recordInTimeline: false,
    pendingUi: { presentation: 'entity', label: 'Removing rule...' },
  };
}

function formatSessionChoiceLabel(sessionRow: {
  id: string;
  title: string | null;
}): string {
  const title = sessionRow.title?.trim();

  if (title) {
    return `${title} (${sessionRow.id.slice(0, 8)})`;
  }

  return `Untitled session (${sessionRow.id.slice(0, 8)})`;
}

function buildSkillSessionChoices({
  db,
  workspace,
  currentSessionId,
}: BuildSkillSessionChoicesProps): SkillSessionChoices {
  const rows = db
    .prepare(
      'SELECT id, title FROM sessions WHERE workspace = ? ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 30',
    )
    .all(workspace) as Array<{ id: string; title: string | null }>;

  const currentRow = currentSessionId
    ? (rows.find((row) => row.id === currentSessionId) ??
      (db
        .prepare('SELECT id, title FROM sessions WHERE id = ?')
        .get(currentSessionId) as { id: string; title: string | null } | null))
    : null;

  const choices: string[] = ['current', 'none'];

  const choiceLabels: Record<string, string> = {
    current: currentRow
      ? `Current session: ${formatSessionChoiceLabel(currentRow)}`
      : 'Current session (if available)',
    none: 'No session context (instructions only)',
  };

  for (const sessionRow of rows) {
    choices.push(sessionRow.id);

    choiceLabels[sessionRow.id] =
      sessionRow.id === currentSessionId
        ? `${formatSessionChoiceLabel(sessionRow)} [current]`
        : formatSessionChoiceLabel(sessionRow);
  }

  return { choices, choiceLabels };
}

function toolInvocationRow(rule: ToolInvocationRule): WebNode {
  const patternFieldName = `pattern-${rule.id}`;

  const actionLabel =
    rule.phase === 'after' && rule.action === 'send'
      ? 'auto send the output for'
      : rule.action === 'continue'
        ? 'auto continue for'
        : rule.phase === 'before'
          ? 'auto stop before'
          : 'auto stop after running';

  const argumentLabel =
    rule.argumentKey === '$file' ? 'file' : rule.argumentKey;

  return {
    type: 'element',
    tag: 'stack',
    props: {
      gap: 'xs',
      className: 'tool-invocations-row',
      entityKey: `tool-invocation:${rule.id}`,
    },
    children: [
      ...(rule.argumentKey && rule.pattern
        ? [
            {
              type: 'element' as const,
              tag: 'form' as const,
              props: {
                action: {
                  type: 'command' as const,
                  command: 'skills',
                  subcommand: 'update-tool-invocation',
                  arguments: { ruleId: rule.id },
                  options: {},
                  refresh: REFRESH_TOOL_INVOCATIONS,
                  recordInTimeline: false,
                },
              },
              children: [
                {
                  type: 'element' as const,
                  tag: 'row' as const,
                  props: {
                    gap: 'sm' as const,
                    itemAlign: 'center' as const,
                    className: 'tool-invocations-rule-line',
                  },
                  children: [
                    {
                      type: 'element' as const,
                      tag: 'text' as const,
                      props: {
                        weight: 'bold' as const,
                        className: 'tool-invocations-name',
                      },
                      children: [textNode(`${rule.tool}:`)],
                    },
                    textBlock(actionLabel, 'muted'),
                    textBlock(`${argumentLabel}:`, 'muted'),
                    {
                      type: 'element' as const,
                      tag: 'textField' as const,
                      props: {
                        formFieldName: patternFieldName,
                        value: rule.pattern,
                        className: 'tool-intervention__rule-pattern',
                        ariaLabel: `${rule.tool} ${rule.argumentKey} pattern`,
                      },
                    },
                    {
                      type: 'element' as const,
                      tag: 'button' as const,
                      props: {
                        label: 'Save',
                        tone: 'warning' as const,
                        className: 'web-button',
                        htmlType: 'submit' as const,
                        disabledUntilFormFieldChanged: patternFieldName,
                      },
                    },
                    {
                      type: 'element' as const,
                      tag: 'button' as const,
                      props: {
                        label: 'Remove',
                        tone: 'danger' as const,
                        className: 'web-button',
                        action: deleteToolInvocationAction(rule.id),
                      },
                    },
                  ],
                },
              ],
            },
          ]
        : [
            {
              type: 'element' as const,
              tag: 'row' as const,
              props: { gap: 'sm' as const, itemAlign: 'center' as const },
              children: [
                {
                  type: 'element' as const,
                  tag: 'text' as const,
                  props: {
                    weight: 'bold' as const,
                    className: 'tool-invocations-name',
                  },
                  children: [textNode(`${rule.tool}:`)],
                },
                textBlock(actionLabel, 'muted'),
              ],
            },
            {
              type: 'element' as const,
              tag: 'box' as const,
              props: { className: 'tool-invocations-args' },
              children: [textBlock(JSON.stringify(rule.args, null, 2))],
            },
            {
              type: 'element' as const,
              tag: 'button' as const,
              props: {
                label: 'Remove',
                tone: 'danger' as const,
                className: 'web-button',
                action: deleteToolInvocationAction(rule.id),
              },
            },
          ]),
    ],
  };
}

function renderLearnCustomSkillTreeItem(): WebNode {
  return {
    type: 'element',
    tag: 'treeItem',
    renderKey: 'skills-group:learn',
    props: {
      id: 'skills-group:learn',
      className: 'skills-manager-group',
      defaultExpanded: false,
      filterText: 'Learn Create Custom Skill AI Session',
      filterName: 'Learn / Create Custom Skill',
      filterPath: 'learn',
    },
    summary: {
      type: 'element',
      tag: 'text',
      props: {
        weight: 'bold',
        className: 'skills-manager-group-title',
      },
      children: [textNode('Learn / Create Custom Skill')],
    },
    children: [
      {
        type: 'element',
        tag: 'form',
        props: {
          className: 'web-form web-form--stacked skills-manager-inline-form',
          action: openLearnSkillTimelineAction(null),
        },
        children: [
          textBlock(
            'Open the editor to write SKILL.md yourself or optionally draft it with AI.',
            'muted',
          ),
          {
            type: 'element',
            tag: 'textField',
            props: {
              formFieldName: 'name',
              inputPlaceholder: 'Skill name (e.g. relay-debug)',
              ariaLabel: 'Custom skill name',
            },
          },
          row([
            {
              type: 'element',
              tag: 'button',
              props: {
                label: 'Open in Timeline',
                tone: 'warning',
                className: 'web-button',
                htmlType: 'submit',
              },
            },
          ]),
        ],
      },
    ],
  };
}

type SkillStudioSubmitProps = {
  draft: SkillDraftSession;
  mode: 'chat' | 'save' | 'discard' | 'catalog';
  label: string;
  tone: 'warning' | 'muted';
};

function skillStudioSubmit({
  draft,
  mode,
  label,
  tone,
}: SkillStudioSubmitProps): WebNode {
  return {
    type: 'element',
    tag: 'button',
    props: {
      label,
      tone,
      className: 'web-button',
      htmlType: 'submit',
      submitAction: learnCardSubmitAction(draft.skillName, mode),
    },
  };
}

function renderSkillAiStatus(draft: SkillDraftSession): WebNode[] {
  return [
    ...(draft.aiStatus ? [textBlock(draft.aiStatus, 'muted')] : []),
    ...(draft.aiRun
      ? [
          row([
            {
              type: 'element' as const,
              tag: 'button' as const,
              props: {
                label: 'Cancel',
                action: {
                  ...learnCardSubmitAction(draft.skillName, 'cancel'),
                  options: { mode: 'cancel', id: draft.aiRun.id },
                },
              },
            },
          ]),
        ]
      : []),
    ...(draft.messages.length > 0
      ? [
          {
            type: 'element' as const,
            tag: 'box' as const,
            props: { className: 'skill-studio-chat-log' },
            children: draft.messages
              .slice(-8)
              .map((turn) =>
                textBlock(
                  `${turn.role === 'user' ? 'You' : 'AI'}: ${turn.content.slice(0, 2000)}`,
                ),
              ),
          },
        ]
      : []),
    ...(draft.suggestion
      ? [
          {
            type: 'element' as const,
            tag: 'box' as const,
            props: {
              className: 'skill-studio-chat-log skill-studio-suggestion',
            },
            children: [textBlock(draft.suggestion.markdown)],
          },
          row([
            {
              type: 'element',
              tag: 'button',
              props: {
                label: 'Replace editor with AI suggestion',
                action: {
                  ...learnCardSubmitAction(draft.skillName, 'apply'),
                  options: { mode: 'apply', id: draft.suggestion.id },
                },
              },
            },
          ]),
        ]
      : []),
  ];
}

function renderSkillModelControls(draft: SkillDraftSession): WebNode {
  if (!draft.modelSources) {
    return row([
      textBlock('Using the workspace model', 'muted'),
      skillStudioSubmit({
        draft,
        mode: 'catalog',
        label: 'Choose model',
        tone: 'muted',
      }),
    ]);
  }

  return row([
    {
      type: 'element',
      tag: 'select',
      props: {
        formFieldName: 'modelSource',
        formOptionFieldNames: ['modelSource'],
        ...draft.modelSources,
        value: draft.modelSourceId,
        ariaLabel: 'AI model source',
        action: learnCardSubmitAction(draft.skillName, 'catalog'),
      },
    },
    {
      type: 'element',
      tag: 'select',
      renderKey: `skill-studio-model:${draft.modelSourceId}`,
      props: {
        formFieldName: 'model',
        ...(draft.models ?? { choices: [WORKSPACE_MODEL_DEFAULT] }),
        ariaLabel: 'AI model',
      },
    },
    skillStudioSubmit({
      draft,
      mode: 'catalog',
      label: 'Reload models',
      tone: 'muted',
    }),
  ]);
}

function stopSkillAiRun(draft: SkillDraftSession, status: string | null): void {
  const run = draft.aiRun;
  draft.aiRun = null;
  draft.aiStatus = status;
  run?.controller.abort();
  publishFragmentInvalidation(draft.aiKey);
}

type StartSkillAiDraftProps = {
  draft: SkillDraftSession;
  instructions: string;
  markdown: string;
  complete: (signal: AbortSignal) => Promise<string>;
};

function startSkillAiDraft({
  draft,
  instructions,
  markdown,
  complete,
}: StartSkillAiDraftProps): void {
  const run = { id: crypto.randomUUID(), controller: new AbortController() };
  draft.aiRun = run;
  draft.aiStatus = 'Drafting with AI… You can keep editing or save.';
  draft.suggestion = null;
  publishFragmentInvalidation(draft.aiKey);

  const timer = setTimeout(() => {
    if (draft.aiRun === run) {
      stopSkillAiRun(
        draft,
        'AI drafting timed out. Use Draft with AI to retry, or choose another model.',
      );
    }
  }, SKILL_DRAFT_TIMEOUT_MS);

  run.controller.signal.addEventListener('abort', () => clearTimeout(timer), {
    once: true,
  });

  void complete(run.controller.signal)
    .then((output) => {
      if (draft.aiRun !== run) {
        return;
      }

      const parsed = parseSkillAiResponse(output, markdown);

      draft.messages.push(
        { role: 'user', content: instructions },
        { role: 'assistant', content: parsed.reply },
      );

      if (parsed.markdown !== markdown) {
        draft.suggestion = { id: run.id, markdown: parsed.markdown };

        draft.aiStatus =
          'AI suggestion ready. Review it before replacing the editor contents.';
      } else {
        draft.aiStatus = 'AI returned no changes to SKILL.md.';
      }
    })
    .catch((error: unknown) => {
      if (draft.aiRun === run) {
        draft.aiStatus = `Could not draft with AI: ${error instanceof Error ? error.message : String(error)}. Use Draft with AI to retry.`;
      }
    })
    .finally(() => {
      clearTimeout(timer);

      if (draft.aiRun === run) {
        draft.aiRun = null;
        publishFragmentInvalidation(draft.aiKey);
      }
    });
}

function skillModelOverride(value: unknown): string | null {
  return typeof value === 'string' && value && value !== WORKSPACE_MODEL_DEFAULT
    ? value
    : null;
}

function renderSkillLearnCard({
  draft,
  savedSkill,
  sessionChoices,
}: RenderSkillLearnCardProps): WebNodeRoot {
  const statusLabel = draft.dirty
    ? 'Unsaved draft'
    : savedSkill
      ? 'Saved in DB'
      : 'New draft';

  const statusTone = draft.dirty
    ? ('warning' as const)
    : savedSkill
      ? ('success' as const)
      : ('muted' as const);

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'skills', subcommand: 'learn' },
    stylesheets: [
      {
        id: 'skills-learn-card',
        cssText: `
          .web-stack.skill-studio-card {
            padding: 0.25rem 0;
          }

          .web-text.skill-studio-title {
            color: var(--color-warning);
          }

          .web-box.skill-studio-chat-log {
            max-height: 22rem;
            overflow: auto;
            padding: 0.65rem;
            background: color-mix(in srgb, var(--color-bg, #000) 90%, var(--color-warning) 10%);
            border-left: 2px solid color-mix(in srgb, var(--color-warning) 65%, transparent);
          }

          .web-textArea.skill-studio-markdown-editor textarea {
            min-height: 18rem;
            font-family: var(--font-mono, monospace);
            font-size: 0.84rem;
          }
          .web-box.skill-studio-suggestion .web-text {
            white-space: pre-wrap;
            font-family: var(--font-mono, monospace);
          }
        `.trim(),
      },
    ],
    tree: {
      type: 'element',
      tag: 'stack',
      props: { gap: 'md', className: 'skill-studio-card' },
      children: [
        {
          type: 'element',
          tag: 'row',
          props: { gap: 'sm', align: 'between', itemAlign: 'center' },
          children: [
            row([
              {
                type: 'element',
                tag: 'text',
                props: { weight: 'bold', className: 'skill-studio-title' },
                children: [textNode(`Custom Skill: ${draft.skillName}`)],
              },
              {
                type: 'element',
                tag: 'badge',
                props: { label: statusLabel, tone: statusTone },
              },
            ]),
            {
              type: 'element',
              tag: 'button',
              props: {
                label: 'Open /skills',
                tone: 'muted',
                className: 'web-button',
                action: {
                  type: 'command',
                  command: 'skills',
                  subcommand: 'list',
                  arguments: {},
                  options: {},
                  recordInTimeline: false,
                  surface: 'modal',
                  modalTitle: 'AI Configuration',
                },
              },
            },
          ],
        },
        ...(draft.statusMessage
          ? [textBlock(draft.statusMessage, 'muted')]
          : []),
        {
          type: 'element',
          tag: 'form',
          renderKey: `skill-studio-form:${draft.skillName}`,
          props: {
            className: 'web-form web-form--stacked',
            formOptionFieldNames: ['session', 'modelSource', 'model'],
            action: learnCardSubmitAction(draft.skillName, 'save'),
          },
          children: [
            stack(
              [
                sectionTitle('SKILL.md', 'Editable'),
                {
                  type: 'element',
                  tag: 'textArea',
                  renderKey: `skill-studio-markdown:${draft.skillName}:${draft.revision}`,
                  props: {
                    formFieldName: 'markdown',
                    value: draft.draftMarkdown,
                    maxRows: 24,
                    className:
                      'instructions-editor skill-studio-markdown-editor',
                    ariaLabel: `Markdown draft for ${draft.skillName}`,
                  },
                },
                row([
                  skillStudioSubmit({
                    draft,
                    mode: 'save',
                    label: 'Save',
                    tone: 'warning',
                  }),
                  skillStudioSubmit({
                    draft,
                    mode: 'discard',
                    label: 'Discard',
                    tone: 'muted',
                  }),
                ]),
                { type: 'element', tag: 'divider' },
                sectionTitle('Draft with AI', 'Optional'),
                renderSkillModelControls(draft),
                {
                  type: 'element',
                  tag: 'select',
                  props: {
                    formFieldName: 'session',
                    choices: sessionChoices.choices,
                    choiceLabels: sessionChoices.choiceLabels,
                    value: draft.sessionSelector,
                    ariaLabel: 'Reference session context',
                  },
                },
                {
                  type: 'element',
                  tag: 'textArea',
                  renderKey: `skill-studio-instructions:${draft.skillName}`,
                  props: {
                    formFieldName: 'instructions',
                    value: '',
                    maxRows: 5,
                    inputPlaceholder:
                      'Describe what AI should draft or revise…',
                    ariaLabel: 'Message to AI skill author',
                  },
                },
                row([
                  skillStudioSubmit({
                    draft,
                    mode: 'chat',
                    label: 'Draft with AI',
                    tone: 'warning',
                  }),
                ]),
                {
                  type: 'element',
                  tag: 'fragment',
                  renderKey: draft.aiKey,
                  props: {
                    fragmentId: registerWebFragment(() => ({
                      nodes: renderSkillAiStatus(draft),
                    })),
                    fragmentAutoLoad: true,
                    fragmentAutoLoadOnly: true,
                    fragmentRefreshKey: draft.aiKey,
                  },
                },
              ],
              'sm',
            ),
          ],
        },
      ],
    },
  };
}

function skillTreeItem(skill: ManagedSkill): WebNode {
  const groupKey = skill.enabled ? 'enabled' : 'disabled';
  const actionLabel = skill.enabled ? 'Disable' : 'Enable';
  const treeItemId = `skill:${skill.name}`;
  const isCustom = skill.source === 'custom';

  const menuChildren: WebNode[] = [
    {
      type: 'element',
      tag: 'menuItem',
      props: {
        label: actionLabel,
        action: toggleAction(skill),
      },
    },
    ...(isCustom
      ? [
          {
            type: 'element' as const,
            tag: 'menuItem' as const,
            props: {
              label: 'Edit / Refine in Timeline',
              action: openLearnSkillTimelineAction(skill.name),
            },
          },
          {
            type: 'element' as const,
            tag: 'menuItem' as const,
            props: {
              label: 'Delete',
              tone: 'danger' as const,
              action: deleteCustomSkillAction(skill.name),
            },
          },
        ]
      : []),
  ];

  return {
    type: 'element',
    tag: 'treeItem',
    renderKey: treeItemId,
    props: {
      id: treeItemId,
      entityKey: treeItemId,
      className: 'skills-manager-item',
      defaultExpanded: false,
      filterText: [skill.name, skill.source, skill.description, skill.markdown]
        .filter(Boolean)
        .join('\n'),
      filterName: skill.name,
      filterPath: `${groupKey}/${skill.name}`,
    },
    summary: {
      type: 'element',
      tag: 'row',
      props: {
        gap: 'sm',
        align: 'between',
        itemAlign: 'center',
        className: 'skills-manager-item-summary',
      },
      children: [
        {
          type: 'element',
          tag: 'row',
          props: {
            gap: 'xs',
            itemAlign: 'center',
            fill: true,
            className: 'skills-manager-title-group',
          },
          children: [
            {
              type: 'element',
              tag: 'text',
              props: {
                weight: 'bold',
                className: 'skills-manager-name',
              },
              children: [textNode(skill.name)],
            },
            ...(isCustom
              ? [
                  {
                    type: 'element' as const,
                    tag: 'badge' as const,
                    props: { label: 'Custom', tone: 'muted' as const },
                  },
                ]
              : []),
          ],
        },
        {
          type: 'element',
          tag: 'overflowMenu',
          props: {
            label: '\u22EE',
            buttonVariant: 'icon',
            ariaLabel: `Actions for ${skill.name}`,
            title: `Actions for ${skill.name}`,
          },
          children: menuChildren,
        },
      ],
    },
    children: [
      ...(skill.description ? [textBlock(skill.description, 'muted')] : []),
      {
        type: 'element',
        tag: 'treeItem',
        renderKey: `skill-markdown:${skill.name}`,
        props: {
          id: `skill-markdown:${skill.name}`,
          className: 'skills-manager-markdown-item',
          defaultExpanded: false,
          filterText: [skill.name, 'Skill markdown', skill.markdown]
            .filter(Boolean)
            .join('\n'),
          filterName: 'Skill markdown',
          filterPath: `${groupKey}/${skill.name}/markdown`,
        },
        summary: {
          type: 'element',
          tag: 'text',
          props: {
            weight: 'semibold',
            tone: 'muted',
            className: 'skills-manager-markdown-title',
          },
          children: [textNode('Skill markdown')],
        },
        children: [
          {
            type: 'element',
            tag: 'box',
            props: {
              className: 'instructions-preview skills-manager-markdown-preview',
            },
            children: [textBlock(skill.markdown)],
          },
        ],
      },
    ],
  };
}

function skillsGroupTreeItem(
  label: 'Enabled' | 'Disabled',
  groupSkills: ManagedSkill[],
): WebNode {
  const groupKey = label.toLowerCase();

  return {
    type: 'element',
    tag: 'treeItem',
    renderKey: `skills-group:${groupKey}`,
    props: {
      id: `skills-group:${groupKey}`,
      className: 'skills-manager-group',
      defaultExpanded: groupSkills.length > 0,
      filterText: label,
      filterName: label,
      filterPath: groupKey,
    },
    summary: {
      type: 'element',
      tag: 'countLabel',
      props: {
        label,
        weight: 'bold',
        className: 'skills-manager-group-title',
      },
    },
    children:
      groupSkills.length > 0
        ? groupSkills.map((skill) => skillTreeItem(skill))
        : [textBlock(`No ${groupKey} skills.`, 'muted')],
  };
}

function renderSkillsManager(skills: ManagedSkill[]): WebNodeRoot {
  const enabledSkills = skills.filter((skill) => skill.enabled);
  const disabledSkills = skills.filter((skill) => !skill.enabled);

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'skills', subcommand: 'list' },
    stylesheets: [
      {
        id: 'skills-manager',
        cssText: `
          .web-treeItem.skills-manager-group {
            padding: 0.35rem 0;
            border-bottom: 1px solid color-mix(in srgb, var(--color-border, currentColor) 55%, transparent);
          }

          .web-treeItem.skills-manager-group:last-child {
            padding-bottom: 0;
            border-bottom: 0;
          }

          .web-countLabel.skills-manager-group-title,
          .web-text.skills-manager-group-title {
            color: var(--color-warning);
          }

          .web-treeItem.skills-manager-item > .web-tree-item-summary {
            align-items: center;
          }

          .web-treeItem.skills-manager-item > .web-tree-item-summary > .web-tree-toggle {
            margin-top: 0;
          }

          .web-row.skills-manager-item-summary {
            flex: 1;
            min-width: 0;
            flex-wrap: nowrap;
          }

          .web-row.skills-manager-title-group {
            min-width: 0;
          }

          .web-text.skills-manager-name {
            color: var(--color-warning);
          }

          .web-text.skills-manager-markdown-title {
            font-size: 0.85rem;
          }

          .web-form.skills-manager-inline-form {
            padding: 0.45rem 0.55rem;
            background: color-mix(in srgb, var(--color-surface-alt, #111) 92%, var(--color-warning) 8%);
            border-left: 2px solid color-mix(in srgb, var(--color-warning) 70%, transparent);
          }

          .web-box.skills-manager-markdown-preview {
            max-height: 14rem;
            overflow: auto;
            padding: 0.55rem;
            background: color-mix(in srgb, var(--color-bg, #000) 88%, var(--color-warning) 12%);
          }

          .web-box.skills-manager-markdown-preview .web-text {
            font-family: var(--font-mono, monospace);
            font-size: 0.82rem;
          }
        `.trim(),
      },
    ],
    tree: {
      type: 'element',
      tag: 'tree',
      props: {
        className: 'skills-manager-tree',
        filterable: true,
        filterPlaceholder: 'Filter skills',
        gap: 'xs',
      },
      children: [
        renderLearnCustomSkillTreeItem(),
        skillsGroupTreeItem('Enabled', enabledSkills),
        skillsGroupTreeItem('Disabled', disabledSkills),
      ],
    },
  };
}

function sectionTitle(label: string, status: string): WebNode {
  return {
    type: 'element',
    tag: 'row',
    props: { gap: 'sm', itemAlign: 'center' },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { weight: 'bold', className: 'instructions-section-title' },
        children: [textNode(label)],
      },
      {
        type: 'element',
        tag: 'badge',
        props: { label: status, tone: 'muted' },
      },
    ],
  };
}

function readAgentsMarkdown(
  cwd: string,
  workspace: 'parent' | 'appweaver',
): string | null {
  const path =
    workspace === 'appweaver'
      ? join(cwd, '.appweaver', 'AGENTS.md')
      : join(cwd, 'AGENTS.md');

  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

type RenderConfigurationManagerProps = {
  seenDb: CoreDb;
  skills: ManagedSkill[];
  runtimeContext: string;
  workspace: 'parent' | 'appweaver';
  workspaceInstructions: string;
  customized: boolean;
  agentsMarkdown: string | null;
  defaultActiveTab: 'instructions' | 'skills' | 'tool-invocations';
};

function renderConfigurationManager({
  seenDb,
  skills,
  runtimeContext,
  workspace,
  workspaceInstructions,
  customized,
  agentsMarkdown,
  defaultActiveTab,
}: RenderConfigurationManagerProps): WebHandlerResult {
  const skillsManager = renderSkillsManager(skills);
  const invocationRules = listToolInvocationRules(seenDb);

  const metaSubcommand =
    defaultActiveTab === 'skills'
      ? 'list'
      : defaultActiveTab === 'tool-invocations'
        ? 'tool-invocations'
        : 'manager';

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'skills', subcommand: metaSubcommand },
    stylesheets: [
      ...(skillsManager.stylesheets ?? []),
      {
        id: 'instructions-manager',
        cssText: `
          .web-stack.instructions-section {
            padding: 0.35rem 0;
          }

          .web-text.instructions-section-title {
            color: var(--color-warning);
          }

          .web-box.instructions-preview {
            max-height: 14rem;
            overflow: auto;
            padding: 0.55rem;
            background: color-mix(in srgb, var(--color-bg, #000) 88%, var(--color-warning) 12%);
          }

          .web-box.instructions-preview .web-text {
            font-family: var(--font-mono, monospace);
            font-size: 0.82rem;
          }

          .web-textArea.instructions-editor textarea {
            min-height: 10rem;
            font-family: var(--font-mono, monospace);
          }

          .web-stack.tool-invocations-row {
            padding: 0.55rem 0;
            border-bottom: 1px solid color-mix(in srgb, var(--color-border, currentColor) 55%, transparent);
          }

          .web-text.tool-invocations-name {
            color: var(--color-warning);
          }

          .web-row.tool-invocations-rule-line {
            flex-wrap: wrap;
          }

          .web-textField.tool-intervention__rule-pattern {
            flex: 1 1 12rem;
            min-width: 8rem;
          }

          .web-textField.tool-intervention__rule-pattern input {
            width: 100%;
            border: 0;
            border-radius: 0;
            background: #000;
            color: var(--color-warning);
            padding: 0.3rem 0.4rem;
            font-family: var(--font-mono, monospace);
          }

          .web-box.tool-invocations-args {
            max-height: 8rem;
            overflow: auto;
            padding: 0.45rem;
            background: color-mix(in srgb, var(--color-bg, #000) 90%, var(--color-warning) 10%);
          }

          .web-box.tool-invocations-args .web-text {
            white-space: pre-wrap;
            font-family: var(--font-mono, monospace);
            font-size: 0.78rem;
          }
        `.trim(),
      },
    ],
    tree: {
      type: 'element',
      tag: 'tabs',
      props: { defaultActiveTabId: defaultActiveTab },
      children: [
        {
          type: 'element',
          tag: 'tabPanel',
          props: { id: 'instructions', label: 'Instructions' },
          children: [
            stack(
              [
                stack(
                  [
                    sectionTitle('Runtime Context', 'Read only'),
                    {
                      type: 'element',
                      tag: 'box',
                      props: { className: 'instructions-preview' },
                      children: [textBlock(runtimeContext)],
                    },
                  ],
                  'xs',
                ),
                {
                  type: 'element',
                  tag: 'form',
                  props: { action: commandAction('set-instructions') },
                  children: [
                    stack(
                      [
                        sectionTitle(
                          'Workspace Instructions',
                          customized ? 'Customized' : 'Default',
                        ),
                        textBlock(`Workspace: ${workspace}`, 'muted'),
                        {
                          type: 'element',
                          tag: 'textArea',
                          props: {
                            formFieldName: 'instructions',
                            value: workspaceInstructions,
                            maxRows: 18,
                            className: 'instructions-editor',
                          },
                        },
                        {
                          type: 'element',
                          tag: 'row',
                          props: { gap: 'sm', itemAlign: 'center' },
                          children: [
                            {
                              type: 'element',
                              tag: 'button',
                              props: {
                                label: 'Save',
                                tone: 'warning',
                                className: 'web-button',
                                htmlType: 'submit',
                              },
                            },
                            {
                              type: 'element',
                              tag: 'button',
                              props: {
                                label: 'Reset to default',
                                tone: 'muted',
                                className: 'web-button',
                                action: commandAction('reset-instructions'),
                              },
                            },
                          ],
                        },
                      ],
                      'xs',
                    ),
                  ],
                },
                stack(
                  [
                    sectionTitle(
                      'AGENTS.md',
                      agentsMarkdown === null ? 'Not found' : 'Read only',
                    ),
                    textBlock(
                      agentsMarkdown === null
                        ? 'No workspace AGENTS.md was found. AppWeaver does not create or edit this file.'
                        : 'Loaded separately by OpenCode. AppWeaver does not edit this file.',
                      'muted',
                    ),
                    ...(agentsMarkdown === null
                      ? []
                      : [
                          {
                            type: 'element' as const,
                            tag: 'box' as const,
                            props: { className: 'instructions-preview' },
                            children: [textBlock(agentsMarkdown)],
                          },
                        ]),
                  ],
                  'xs',
                ),
              ],
              'md',
            ),
          ],
        },
        {
          type: 'element',
          tag: 'tabPanel',
          props: { id: 'skills', label: 'Skills' },
          children: [skillsManager.tree],
        },
        {
          type: 'element',
          tag: 'tabPanel',
          props: { id: 'tool-invocations', label: 'Tool Invocations' },
          children: [
            invocationRules.length > 0
              ? stack(invocationRules.map(toolInvocationRow), 'xs')
              : textBlock('No remembered tool invocation rules.', 'muted'),
          ],
        },
      ],
    },
  };
}

function payloadRecord(
  payload: unknown,
  field: 'arguments' | 'options',
): Record<string, unknown> | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }

  const value = (payload as Record<string, unknown>)[field];

  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function instructionsFromPayload(payload: unknown): string | null {
  const args = payloadRecord(payload, 'arguments');
  const instructions = args?.instructions;

  return typeof instructions === 'string' ? instructions : null;
}

function parseLearnCliTokens(tokens: string[]): {
  name: string;
  sessionSelector: string;
  instructions: string;
} {
  let sessionSelector = 'current';
  const positional: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    if ((token === '--session' || token === '-s') && tokens[i + 1]) {
      sessionSelector = tokens[i + 1];
      i += 1;
      continue;
    }

    positional.push(token);
  }

  return {
    name: positional[0] ?? '',
    sessionSelector,
    instructions: positional.slice(1).join(' ').trim(),
  };
}

function resolveSkillReferenceTranscript({
  db,
  workspace,
  sessionSelector,
  currentSessionId,
}: ResolveSkillReferenceTranscriptProps): SkillReferenceTranscript | null {
  const trimmedSelector = sessionSelector.trim();

  if (!trimmedSelector || trimmedSelector.toLowerCase() === 'none') {
    return null;
  }

  let resolvedSession: { id: string; title: string | null } | null = null;

  if (trimmedSelector.toLowerCase() === 'current') {
    if (!currentSessionId) {
      return null;
    }

    resolvedSession = db
      .prepare('SELECT id, title FROM sessions WHERE id = ?')
      .get(currentSessionId) as { id: string; title: string | null } | null;
  } else {
    resolvedSession =
      (db
        .prepare('SELECT id, title FROM sessions WHERE id = ?')
        .get(trimmedSelector) as { id: string; title: string | null } | null) ??
      (db
        .prepare(
          'SELECT id, title FROM sessions WHERE workspace = ? AND LOWER(title) = LOWER(?) ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 1',
        )
        .get(workspace, trimmedSelector) as {
        id: string;
        title: string | null;
      } | null);
  }

  if (!resolvedSession) {
    return null;
  }

  const rows = db
    .prepare(
      'SELECT role, content FROM session_messages WHERE session_id = ? ORDER BY id DESC LIMIT 40',
    )
    .all(resolvedSession.id) as Array<{ role: string; content: string }>;

  if (rows.length === 0) {
    return null;
  }

  const formattedMessages = rows
    .reverse()
    .map((row) => {
      const clipped =
        row.content.length > 1500
          ? `${row.content.slice(0, 1500)}…`
          : row.content;

      return `[${row.role.toUpperCase()}]\n${clipped}`;
    })
    .join('\n\n');

  const transcript =
    formattedMessages.length > 24000
      ? formattedMessages.slice(-24000)
      : formattedMessages;

  return {
    sessionId: resolvedSession.id,
    sessionLabel: formatSessionChoiceLabel(resolvedSession),
    transcript,
  };
}

function buildSkillLearnPrompt({
  skillName,
  instructions,
  currentDraftMarkdown,
  conversation,
  reference,
}: BuildSkillLearnPromptProps): string {
  const sections: string[] = [
    `Target skill name: ${skillName}`,
    '',
    'You are collaborating with the user to write or refine an OpenCode SKILL.md document.',
    'Format your response in two parts:',
    '1. A concise conversational reply to the user (summarize what you drafted/changed, or answer their question).',
    `2. The complete updated SKILL.md wrapped inside <skill_markdown>...</skill_markdown> tags. Inside <skill_markdown>, start with YAML frontmatter delimited by --- containing \`name: ${skillName}\` and a 1-2 sentence \`description\`, followed by the skill Markdown body.`,
  ];

  if (currentDraftMarkdown.trim()) {
    sections.push('', 'Current SKILL.md draft:', currentDraftMarkdown);
  }

  if (reference) {
    sections.push(
      '',
      `Reference session transcript (${reference.sessionLabel}):`,
      reference.transcript,
    );
  }

  if (conversation.length > 0) {
    sections.push(
      '',
      'Conversation history so far:',
      conversation
        .map((turn) => `[${turn.role.toUpperCase()}]: ${turn.content}`)
        .join('\n\n'),
    );
  }

  sections.push(
    '',
    'Latest user message:',
    instructions ||
      'Extract the reusable workflow, conventions, and lessons from the reference session into this skill.',
  );

  return sections.join('\n');
}

function parseSkillAiResponse(
  rawOutput: string,
  previousMarkdown: string,
): { reply: string; markdown: string } {
  const trimmed = rawOutput.trim();

  const tagMatch = trimmed.match(
    /<skill_markdown>([\s\S]*?)<\/skill_markdown>/i,
  );

  if (tagMatch) {
    const inner = tagMatch[1]
      .trim()
      .replace(/^```(?:markdown|md|yaml)?\s*\n?/i, '')
      .replace(/\n?```\s*$/, '')
      .trim();

    const outside = trimmed
      .replace(/<skill_markdown>[\s\S]*?<\/skill_markdown>/i, '')
      .trim();

    return {
      reply:
        outside ||
        'Updated the SKILL.md draft below. Review it and click Save when ready.',
      markdown: inner || previousMarkdown,
    };
  }

  if (trimmed.startsWith('---')) {
    return {
      reply:
        'Updated the SKILL.md draft below. Let me know if you want any adjustments, or click Save.',
      markdown: trimmed,
    };
  }

  return {
    reply: trimmed,
    markdown: previousMarkdown,
  };
}

export const handleSkillsRoot: BuiltinHandler = async (ctx) => {
  const sub = ctx.args[0]?.toLowerCase() ?? 'manager';

  if (sub === 'help') {
    return renderBuiltinHelpText({
      prefix: ctx.prefix,
      root: 'skills',
      topic: ctx.args[1]?.toLowerCase() ?? null,
    });
  }

  if (sub === 'manager' || sub === 'list' || sub === 'tool-invocations') {
    return handleError(async () => {
      const workspace = getWorkspaceTarget(ctx.seenDb);

      const configuredInstructions = getWorkspaceInstructions(
        ctx.seenDb,
        workspace,
      );

      return renderConfigurationManager({
        seenDb: ctx.seenDb,
        skills: listManagedSkills({
          db: ctx.seenDb,
          dmBotRoot: ctx.dmBotRoot,
          workspaceRoot: ctx.cwd,
        }),
        runtimeContext: buildActiveRuntimeContext({
          backendName: 'opencode',
          dmBotRoot: ctx.dmBotRoot,
          cwd: ctx.cwd,
          sessionId: null,
          sessionTitle: null,
        }),
        workspace,
        workspaceInstructions: configuredInstructions.instructions,
        customized: configuredInstructions.customized,
        agentsMarkdown: readAgentsMarkdown(ctx.cwd, workspace),
        defaultActiveTab:
          sub === 'list'
            ? 'skills'
            : sub === 'tool-invocations'
              ? 'tool-invocations'
              : 'instructions',
      });
    }, 'Failed to open AI configuration');
  }

  if (sub === 'set-instructions') {
    return handleError(async () => {
      const workspace = getWorkspaceTarget(ctx.seenDb);

      const instructions =
        instructionsFromPayload(ctx.jsonPayload) ?? ctx.args.slice(1).join(' ');

      setWorkspaceInstructions(ctx.seenDb, workspace, instructions);

      return `Instructions customized for the ${workspace} workspace.`;
    }, 'Failed to save workspace instructions');
  }

  if (sub === 'reset-instructions') {
    return handleError(async () => {
      const workspace = getWorkspaceTarget(ctx.seenDb);

      resetWorkspaceInstructions(ctx.seenDb, workspace);

      return `Instructions reset to the default for the ${workspace} workspace.`;
    }, 'Failed to reset workspace instructions');
  }

  if (sub === 'set') {
    return handleError(async () => {
      const skillName = ctx.args[1] ?? '';
      const status = ctx.args[2]?.toLowerCase();

      if (status !== 'enable' && status !== 'disable') {
        return `Usage: ${ctx.prefix}skills set <name> enable|disable`;
      }

      setManagedSkillEnabled({
        db: ctx.seenDb,
        dmBotRoot: ctx.dmBotRoot,
        workspaceRoot: ctx.cwd,
        skillName,
        enabled: status === 'enable',
      });

      return `${skillName} ${status === 'enable' ? 'enabled' : 'disabled'} for this workspace.`;
    }, 'Failed to update skill');
  }

  if (sub === 'learn') {
    return handleError(async (): Promise<WebHandlerResult> => {
      const workspace = getWorkspaceTarget(ctx.seenDb);

      const currentSessionId =
        ctx.sessionId ??
        getState(
          ctx.seenDb,
          ctx.source === 'web'
            ? webSessionStateKey(workspace)
            : STATE_CURRENT_SESSION,
        );

      const payloadArgs = payloadRecord(ctx.jsonPayload, 'arguments');
      const payloadOptions = payloadRecord(ctx.jsonPayload, 'options');
      const cliParsed = parseLearnCliTokens(ctx.args.slice(1));

      const rawName =
        typeof payloadArgs?.name === 'string' && payloadArgs.name.trim()
          ? payloadArgs.name.trim()
          : cliParsed.name;

      if (!rawName) {
        return `Usage: ${ctx.prefix}skills learn <name> [--session <id|current|none>] [instructions]`;
      }

      const skillName = normalizeCustomSkillName(rawName);

      const mode =
        typeof payloadOptions?.mode === 'string' ? payloadOptions.mode : 'chat';

      const sessionSelector =
        typeof payloadOptions?.session === 'string' &&
        payloadOptions.session.trim()
          ? payloadOptions.session.trim()
          : cliParsed.sessionSelector;

      const rawInstructions = payloadArgs?.instructions;

      const instructions =
        typeof rawInstructions === 'string'
          ? rawInstructions.trim()
          : Array.isArray(rawInstructions)
            ? rawInstructions.map(String).join(' ').trim()
            : cliParsed.instructions;

      const submittedMarkdown =
        typeof payloadArgs?.markdown === 'string' ? payloadArgs.markdown : null;

      let existing = getCustomSkill(ctx.seenDb, skillName);

      const draft = getOrCreateSkillDraftSession({
        workspace,
        skillName,
        existingMarkdown: existing?.markdown ?? null,
        sessionSelector,
        timelineId: ctx.source === 'web' ? currentSessionId : null,
      });

      const sessionChoices = buildSkillSessionChoices({
        db: ctx.seenDb,
        workspace,
        currentSessionId,
      });

      const renderCard = () =>
        renderSkillLearnCard({ draft, savedSkill: existing, sessionChoices });

      if (ctx.source === 'web' && mode === 'open') {
        return renderCard();
      }

      if (ctx.source === 'web' && mode === 'catalog') {
        const source = createModelSourceCoordinator(ctx.seenDb);
        const sourceId = skillModelOverride(payloadOptions?.modelSource);
        const request = Symbol();
        draft.catalogRequest = request;

        try {
          if (!draft.modelSources) {
            const sources = await source.listSources(workspace, null);

            if (draft.catalogRequest !== request) {
              return renderCard();
            }

            draft.modelSources = {
              choices: [
                WORKSPACE_MODEL_DEFAULT,
                ...sources.map((item) => item.providerId),
              ],
              choiceLabels: Object.fromEntries([
                [WORKSPACE_MODEL_DEFAULT, 'Workspace model source'],
                ...sources.map((item) => [item.providerId, item.title]),
              ]),
            };
          }

          const snapshot = await source.getSnapshot(
            workspace,
            'opencode',
            sourceId ?? undefined,
          );

          if (draft.catalogRequest !== request) {
            return renderCard();
          }

          const models = snapshot.models.filter(
            (model) => model.availability.status === 'available',
          );

          draft.modelSourceId = sourceId ?? WORKSPACE_MODEL_DEFAULT;

          draft.models = {
            choices: [
              WORKSPACE_MODEL_DEFAULT,
              ...models.map((model) => model.id),
            ],
            choiceLabels: Object.fromEntries([
              [
                WORKSPACE_MODEL_DEFAULT,
                `Default model (${snapshot.state.effectiveModelId})`,
              ],
              ...models.map((model) => [model.id, model.label]),
            ]),
          };

          draft.statusMessage = null;
        } catch (error) {
          if (draft.catalogRequest === request) {
            draft.modelSourceId = sourceId ?? WORKSPACE_MODEL_DEFAULT;
            draft.models = null;
            draft.statusMessage = `Could not load models: ${error instanceof Error ? error.message : String(error)}`;
          }
        } finally {
          if (draft.catalogRequest === request) {
            draft.catalogRequest = null;
          }
        }

        return renderCard();
      }

      if (ctx.source === 'web' && mode === 'cancel') {
        if (draft.aiRun && draft.aiRun.id === payloadOptions?.id) {
          stopSkillAiRun(draft, 'AI drafting canceled.');
        }

        return renderCard();
      }

      if (ctx.source === 'web' && mode === 'apply') {
        if (draft.suggestion && draft.suggestion.id === payloadOptions?.id) {
          draft.draftMarkdown = draft.suggestion.markdown;
          draft.dirty = true;
          draft.revision += 1;
          draft.suggestion = null;
          draft.aiStatus = null;

          draft.statusMessage =
            'AI suggestion applied. Review and click Save when ready.';

          publishFragmentInvalidation(draft.aiKey);
        }

        return renderCard();
      }

      if (mode === 'save') {
        const markdownToSave = (
          submittedMarkdown ?? draft.draftMarkdown
        ).trim();

        if (!markdownToSave) {
          throw new Error('Markdown draft cannot be empty.');
        }

        const saved = upsertCustomSkill({
          db: ctx.seenDb,
          dmBotRoot: ctx.dmBotRoot,
          workspaceRoot: ctx.cwd,
          skillName,
          markdown: markdownToSave,
          enableInWorkspace: existing ? null : true,
        });

        existing = getCustomSkill(ctx.seenDb, skillName);
        draft.draftMarkdown = saved.markdown;
        draft.dirty = false;
        draft.revision += 1;

        const savedManaged = listManagedSkills({
          db: ctx.seenDb,
          dmBotRoot: ctx.dmBotRoot,
          workspaceRoot: ctx.cwd,
        }).find((skill) => skill.name === saved.name);

        draft.statusMessage = `Saved ${saved.name} (${savedManaged?.enabled ? 'enabled' : 'disabled'}).`;

        return renderCard();
      }

      if (mode === 'discard') {
        draft.draftMarkdown =
          existing?.markdown ?? defaultSkillMarkdownTemplate(skillName);

        draft.messages = [];
        draft.suggestion = null;
        stopSkillAiRun(draft, null);
        draft.dirty = false;
        draft.revision += 1;

        draft.statusMessage = existing
          ? `Discarded unsaved changes and restored ${skillName} from database.`
          : 'Discarded unsaved draft.';

        return renderCard();
      }

      if (!instructions) {
        if (ctx.source === 'web') {
          if (mode === 'chat' && !draft.aiRun) {
            draft.aiStatus =
              'Enter a prompt to draft with AI, or edit and save SKILL.md above.';

            publishFragmentInvalidation(draft.aiKey);
          }

          return renderCard();
        }

        return `Usage: ${ctx.prefix}skills learn <name> [--session <id|current|none>] <instructions>`;
      }

      if (ctx.source === 'web' && draft.aiRun) {
        return renderCard();
      }

      const markdown = submittedMarkdown ?? draft.draftMarkdown;

      const reference = resolveSkillReferenceTranscript({
        db: ctx.seenDb,
        workspace,
        sessionSelector: draft.sessionSelector,
        currentSessionId,
      });

      const promptText = buildSkillLearnPrompt({
        skillName,
        instructions,
        currentDraftMarkdown: markdown,
        conversation: draft.messages,
        reference,
      });

      const agent = createPluginAgentService({
        db: ctx.seenDb,
        dmBotRoot: ctx.dmBotRoot,
        parentOfBotRoot: ctx.parentOfBotRoot,
        attachUrl: ctx.attachUrl,
      });

      const modelSourceId = skillModelOverride(payloadOptions?.modelSource);
      const modelId = skillModelOverride(payloadOptions?.model);

      if (
        ctx.source === 'web' &&
        modelId &&
        (draft.modelSourceId !== (modelSourceId ?? WORKSPACE_MODEL_DEFAULT) ||
          !draft.models?.choices.includes(modelId))
      ) {
        draft.aiStatus =
          'Select a model from the current source before drafting.';

        publishFragmentInvalidation(draft.aiKey);

        return renderCard();
      }

      const complete = async (
        abortSignal: AbortSignal | null,
      ): Promise<string> => {
        const completion = await agent.completeText({
          messages: [
            {
              role: 'system',
              content:
                'You are an expert AI skill author for OpenCode. Help the user iteratively design and refine a concise, high-signal SKILL.md file with valid YAML frontmatter.',
              reasoning: null,
            },
            {
              role: 'user',
              content: promptText,
              reasoning: null,
            },
          ],
          workspaceTarget: workspace,
          modelSourceId,
          modelId,
          abortSignal,
        });

        const rawOutput = getMessageOutput(completion.outputs).trim();

        if (!rawOutput || rawOutput === '(no output)') {
          throw new Error('Model returned an empty response');
        }

        return rawOutput;
      };

      if (ctx.source === 'web') {
        startSkillAiDraft({ draft, instructions, markdown, complete });

        return renderCard();
      }

      const parsed = parseSkillAiResponse(await complete(null), markdown);

      draft.messages.push(
        { role: 'user', content: instructions },
        { role: 'assistant', content: parsed.reply },
      );

      draft.draftMarkdown = parsed.markdown;
      draft.dirty = true;
      draft.revision += 1;

      const saved = upsertCustomSkill({
        db: ctx.seenDb,
        dmBotRoot: ctx.dmBotRoot,
        workspaceRoot: ctx.cwd,
        skillName,
        markdown: draft.draftMarkdown,
        enableInWorkspace: existing ? null : true,
      });

      draft.dirty = false;

      return `${existing ? 'Refined' : 'Created'} custom skill ${saved.name}${reference ? ` using context from ${reference.sessionLabel}` : ''}.\n\n${parsed.reply}`;
    }, 'Failed to learn custom skill');
  }

  if (sub === 'save-custom') {
    return handleError(async () => {
      const payloadArgs = payloadRecord(ctx.jsonPayload, 'arguments');

      const rawName =
        typeof payloadArgs?.name === 'string' && payloadArgs.name.trim()
          ? payloadArgs.name.trim()
          : (ctx.args[1] ?? '');

      const markdown =
        typeof payloadArgs?.markdown === 'string'
          ? payloadArgs.markdown
          : ctx.args.slice(2).join(' ');

      if (!rawName || !markdown.trim()) {
        return `Usage: ${ctx.prefix}skills save-custom <name> <markdown>`;
      }

      const saved = upsertCustomSkill({
        db: ctx.seenDb,
        dmBotRoot: ctx.dmBotRoot,
        workspaceRoot: ctx.cwd,
        skillName: rawName,
        markdown,
        enableInWorkspace: null,
      });

      return `Saved custom skill ${saved.name}.`;
    }, 'Failed to save custom skill');
  }

  if (sub === 'delete-custom') {
    return handleError(async () => {
      const payloadArgs = payloadRecord(ctx.jsonPayload, 'arguments');

      const rawName =
        typeof payloadArgs?.name === 'string' && payloadArgs.name.trim()
          ? payloadArgs.name.trim()
          : (ctx.args[1] ?? '');

      if (!rawName) {
        return `Usage: ${ctx.prefix}skills delete-custom <name>`;
      }

      const normalizedName = normalizeCustomSkillName(rawName);

      const deleted = deleteCustomSkill({
        db: ctx.seenDb,
        dmBotRoot: ctx.dmBotRoot,
        workspaceRoots: [ctx.dmBotRoot, ctx.parentOfBotRoot],
        skillName: normalizedName,
      });

      if (!deleted) {
        return `Custom skill ${normalizedName} not found.`;
      }

      return `Deleted custom skill ${normalizedName}.`;
    }, 'Failed to delete custom skill');
  }

  if (sub === 'delete-tool-invocation') {
    const ruleId =
      ctx.jsonPayload && typeof ctx.jsonPayload === 'object'
        ? (ctx.jsonPayload as { arguments?: { ruleId?: unknown } }).arguments
            ?.ruleId
        : null;

    if (
      typeof ruleId !== 'string' ||
      !deleteToolInvocationRule(ctx.seenDb, ruleId)
    ) {
      return 'Tool invocation rule not found.';
    }

    return 'Tool invocation rule removed.';
  }

  if (sub === 'update-tool-invocation') {
    const args =
      ctx.jsonPayload && typeof ctx.jsonPayload === 'object'
        ? (ctx.jsonPayload as { arguments?: Record<string, unknown> }).arguments
        : null;

    const ruleId = typeof args?.ruleId === 'string' ? args.ruleId : null;

    const patternEntry = Object.entries(args ?? {}).find(([key]) =>
      key.startsWith('pattern-'),
    );

    const pattern =
      typeof patternEntry?.[1] === 'string' ? patternEntry[1].trim() : '';

    if (
      !ruleId ||
      !pattern ||
      !updateToolInvocationRulePattern({
        db: ctx.seenDb,
        ruleId,
        pattern,
      })
    ) {
      return 'Tool invocation rule not found or pattern is empty.';
    }

    return 'Tool invocation rule updated.';
  }

  return `Usage: ${ctx.prefix}skills manager`;
};
