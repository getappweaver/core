import { randomUUID } from 'crypto';

import { z } from 'zod';

import { log } from '@src/logger';
import type { WebNode, WebNodeRoot } from '@src/web/ui-schema';
import {
  multiChoiceQuestion,
  textBlock,
  textNode,
  type MultiChoiceOption,
} from '@src/web/widgets';

import type { AgentStreamChunk } from './agent-stream-chunk';

const CANCEL_VALUE = '__acp_cancel__';

const PermissionOptionSchema = z.object({
  optionId: z.string().min(1).max(500),
  name: z.string().min(1).max(500),
  kind: z.string().optional(),
});

const RequestPermissionParamsSchema = z.object({
  sessionId: z.string().optional(),
  toolCall: z
    .object({
      toolCallId: z.string().optional(),
      title: z.string().optional(),
      kind: z.string().optional(),
      rawInput: z.record(z.string(), z.unknown()).optional().catch(undefined),
    })
    .optional(),
  options: z.array(PermissionOptionSchema).min(1).max(20),
});

export type AcpPermissionResponse = {
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
};

export type AcpPermissionPrompt = {
  requestId: string;
  prompt: WebNodeRoot;
};

type PendingAcpPermission = {
  sessionId: string;
  prompt: WebNodeRoot;
  validOptionIds: Set<string>;
  replying: boolean;
  resolve: (response: AcpPermissionResponse) => void;
};

const pendingPermissions = new Map<string, PendingAcpPermission>();
const permissionListeners = new Set<(sessionId: string) => void>();

function notifyPermissionListeners(sessionId: string): void {
  for (const listener of permissionListeners) {
    try {
      listener(sessionId);
    } catch (error) {
      log.warn(`ACP permission notification failed: ${String(error)}`);
    }
  }
}

export function watchAcpPermissions(
  listener: (sessionId: string) => void,
): () => void {
  permissionListeners.add(listener);

  return () => {
    permissionListeners.delete(listener);
  };
}

export function listAcpPermissionPrompts(
  sessionId: string,
): AcpPermissionPrompt[] {
  return [...pendingPermissions.entries()]
    .filter(([, entry]) => entry.sessionId === sessionId)
    .map(([requestId, entry]) => ({
      requestId,
      prompt: entry.prompt,
    }));
}

function summarizePermissionToolCall(
  toolCall: z.infer<typeof RequestPermissionParamsSchema>['toolCall'],
): string {
  const title = toolCall?.title?.trim() || toolCall?.kind?.trim() || 'Tool';
  const rawInput = toolCall?.rawInput;

  if (!rawInput) {
    return title;
  }

  const detail =
    typeof rawInput.command === 'string'
      ? rawInput.command.trim()
      : typeof rawInput.CommandLine === 'string'
        ? rawInput.CommandLine.trim()
        : typeof rawInput.path === 'string'
          ? rawInput.path.trim()
          : typeof rawInput.Path === 'string'
            ? rawInput.Path.trim()
            : '';

  if (detail && !title.includes(detail)) {
    return `${title}\n${detail}`;
  }

  return title;
}

type RequestAcpPermissionProps = {
  sessionId: string;
  params: unknown;
};

export function requestAcpPermission({
  sessionId,
  params,
}: RequestAcpPermissionProps): Promise<AcpPermissionResponse> {
  const parsed = RequestPermissionParamsSchema.safeParse(params);

  if (!parsed.success) {
    return Promise.resolve({ outcome: { outcome: 'cancelled' } });
  }

  const { toolCall, options } = parsed.data;
  const requestId = `acp-permission:${randomUUID()}`;
  const validOptionIds = new Set(options.map((option) => option.optionId));

  const hasRejectOption = options.some(
    (option) =>
      option.kind === 'reject_once' || option.kind === 'reject_always',
  );

  const choices: MultiChoiceOption[] = options.map((option) => ({
    label: option.name,
    value: option.optionId,
    ...(option.kind === 'allow_once' ? { tone: 'warning' as const } : {}),
  }));

  if (!hasRejectOption) {
    choices.push({ label: 'Cancel', value: CANCEL_VALUE });
  }

  const prompt = multiChoiceQuestion({
    command: 'agent',
    subcommand: 'permission',
    question: summarizePermissionToolCall(toolCall),
    options: choices,
  });

  return new Promise<AcpPermissionResponse>((resolve) => {
    pendingPermissions.set(requestId, {
      sessionId,
      prompt,
      validOptionIds,
      replying: false,
      resolve,
    });

    notifyPermissionListeners(sessionId);
  });
}

export async function replyAcpPermission(
  requestId: string,
  answer: string,
): Promise<void> {
  const entry = pendingPermissions.get(requestId);

  if (!entry || entry.replying) {
    throw new Error(
      'ACP permission is no longer pending or is already being answered',
    );
  }

  if (answer !== CANCEL_VALUE && !entry.validOptionIds.has(answer)) {
    throw new Error('Invalid ACP permission decision');
  }

  entry.replying = true;
  pendingPermissions.delete(requestId);
  notifyPermissionListeners(entry.sessionId);

  entry.resolve(
    answer === CANCEL_VALUE
      ? { outcome: { outcome: 'cancelled' } }
      : { outcome: { outcome: 'selected', optionId: answer } },
  );
}

export function cancelAcpPermissionsForSession(sessionId: string): void {
  let changed = false;

  for (const [requestId, entry] of pendingPermissions) {
    if (entry.sessionId !== sessionId) {
      continue;
    }

    pendingPermissions.delete(requestId);
    entry.resolve({ outcome: { outcome: 'cancelled' } });
    changed = true;
  }

  if (changed) {
    notifyPermissionListeners(sessionId);
  }
}

// ---------------------------------------------------------------------------
// ACP form elicitation (elicitation/create -> interactive question prompt)
// ---------------------------------------------------------------------------

const ElicitationParamsSchema = z.object({
  mode: z.string().optional(),
  message: z.string().min(1).max(8_000),
  sessionId: z.string().optional(),
  requestedSchema: z
    .object({
      type: z.literal('object'),
      properties: z.record(z.string(), z.record(z.string(), z.unknown())),
      required: z.array(z.string()).optional(),
    })
    .optional(),
});

export type AcpElicitationResponse =
  | { action: 'accept'; content: Record<string, unknown> }
  | { action: 'decline' | 'cancel' };

type ElicitationChoice = {
  value: string;
  label: string;
};

type ElicitationField = {
  key: string;
  title: string;
  description: string | null;
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'string_array';
  choices: ElicitationChoice[];
  required: boolean;
};

type PendingAcpQuestion = {
  sessionId: string;
  fields: ElicitationField[];
  resolve: (response: AcpElicitationResponse) => void;
};

const pendingQuestions = new Map<string, PendingAcpQuestion>();

function extractChoices(schema: Record<string, unknown>): ElicitationChoice[] {
  for (const key of ['oneOf', 'anyOf'] as const) {
    const variants = Array.isArray(schema[key]) ? schema[key] : null;

    if (!variants) {
      continue;
    }

    const choices: ElicitationChoice[] = [];

    for (const item of variants) {
      if (!item || typeof item !== 'object') {
        continue;
      }

      const rec = item as Record<string, unknown>;

      const value =
        typeof rec.const === 'string' && rec.const.length > 0
          ? rec.const
          : Array.isArray(rec.enum) &&
              rec.enum.length === 1 &&
              typeof rec.enum[0] === 'string' &&
              rec.enum[0].length > 0
            ? rec.enum[0]
            : null;

      if (value) {
        choices.push({
          value,
          label:
            typeof rec.title === 'string' && rec.title.trim()
              ? rec.title.trim()
              : value,
        });
      }
    }

    if (choices.length > 0) {
      return choices;
    }
  }

  const enumValues = Array.isArray(schema.enum) ? schema.enum : null;

  if (enumValues) {
    const enumNames = Array.isArray(schema.enumNames) ? schema.enumNames : [];

    return enumValues
      .map((value, index): ElicitationChoice | null => {
        if (typeof value !== 'string' || value.length === 0) {
          return null;
        }

        const label =
          typeof enumNames[index] === 'string' && enumNames[index].trim()
            ? enumNames[index].trim()
            : value;

        return { value, label };
      })
      .filter((choice): choice is ElicitationChoice => choice !== null);
  }

  return [];
}

function parseElicitationFields(
  requestedSchema: NonNullable<
    z.infer<typeof ElicitationParamsSchema>['requestedSchema']
  >,
): ElicitationField[] {
  const requiredSet = new Set(requestedSchema.required ?? []);
  const fields: ElicitationField[] = [];

  for (const [key, raw] of Object.entries(requestedSchema.properties)) {
    const title =
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim()
        : key;

    const description =
      typeof raw.description === 'string' && raw.description.trim()
        ? raw.description.trim()
        : null;

    const type = raw.type;

    if (type === 'boolean') {
      fields.push({
        key,
        title,
        description,
        kind: 'boolean',
        choices: [
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ],
        required: requiredSet.has(key),
      });

      continue;
    }

    if (type === 'array') {
      const itemChoices =
        raw.items && typeof raw.items === 'object'
          ? extractChoices(raw.items as Record<string, unknown>)
          : [];

      const choices =
        itemChoices.length > 0 ? itemChoices : extractChoices(raw);

      fields.push({
        key,
        title,
        description,
        kind: 'string_array',
        choices,
        required: requiredSet.has(key),
      });

      continue;
    }

    if (type === 'number' || type === 'integer') {
      fields.push({
        key,
        title,
        description,
        kind: type,
        choices: [],
        required: requiredSet.has(key),
      });

      continue;
    }

    fields.push({
      key,
      title,
      description,
      kind: 'string',
      choices: extractChoices(raw),
      required: requiredSet.has(key),
    });
  }

  return fields;
}

type ElicitationQuestionGroup = {
  primaryIndex: number;
  primary: ElicitationField;
  companionIndex: number | null;
  companion: ElicitationField | null;
};

function isCompanionOtherField(
  primary: ElicitationField,
  candidate: ElicitationField,
): boolean {
  if (
    primary.choices.length === 0 ||
    primary.kind === 'boolean' ||
    candidate.kind !== 'string' ||
    candidate.choices.length > 0 ||
    candidate.required
  ) {
    return false;
  }

  const normalizedTitle = candidate.title.trim().toLowerCase();

  if (normalizedTitle === 'other') {
    return true;
  }

  const lowerKey = candidate.key.toLowerCase();
  const lowerPrimaryKey = primary.key.toLowerCase();

  return (
    lowerKey === `${lowerPrimaryKey}_other` ||
    lowerKey === `${lowerPrimaryKey}other` ||
    lowerKey === `${lowerPrimaryKey}_custom`
  );
}

function buildElicitationPrompt(
  message: string,
  fields: ElicitationField[],
): WebNodeRoot {
  const fieldNames = fields.map((_, index) => `answer-${index}`);
  const groups: ElicitationQuestionGroup[] = [];

  for (let index = 0; index < fields.length; index += 1) {
    const primary = fields[index]!;
    const next = fields[index + 1] ?? null;

    if (next && isCompanionOtherField(primary, next)) {
      groups.push({
        primaryIndex: index,
        primary,
        companionIndex: index + 1,
        companion: next,
      });

      index += 1;
      continue;
    }

    groups.push({
      primaryIndex: index,
      primary,
      companionIndex: null,
      companion: null,
    });
  }

  const fieldNodes: WebNode[] = [];

  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const { primaryIndex, primary, companionIndex, companion } =
      groups[groupIndex]!;

    const fieldName = fieldNames[primaryIndex]!;
    const children: WebNode[] = [];

    if (groupIndex > 0) {
      fieldNodes.push({ type: 'element', tag: 'divider' });
    }

    const usesKeyFallback =
      primary.title === primary.key && primary.description;

    const headingText = usesKeyFallback ? primary.description! : primary.title;

    const showDescription =
      primary.description &&
      primary.description !== message &&
      primary.description !== headingText;

    if (groups.length > 1 || headingText !== message) {
      const displayHeading =
        groups.length > 1 ? `${groupIndex + 1}. ${headingText}` : headingText;

      children.push({
        type: 'element',
        tag: 'text',
        props: { weight: 'bold' },
        children: [textNode(displayHeading)],
      });
    }

    if (showDescription) {
      children.push(textBlock(primary.description!, 'muted'));
    }

    if (primary.choices.length > 0) {
      const allowEmpty = !primary.required || companion !== null;

      children.push({
        type: 'element',
        tag: 'choiceField',
        props: {
          formFieldName: fieldName,
          choices: primary.choices.map((choice) => choice.value),
          choiceLabels: Object.fromEntries(
            primary.choices.map((choice) => [choice.value, choice.label]),
          ),
          ...(primary.kind === 'string_array'
            ? { multiple: true as const }
            : {}),
          ...(allowEmpty ? { allowEmpty: true as const } : {}),
        },
      });

      if (companion !== null && companionIndex !== null) {
        const companionLabel = companion.title.trim();

        children.push({
          type: 'element',
          tag: 'textArea',
          props: {
            formFieldName: fieldNames[companionIndex]!,
            inputPlaceholder: companionLabel
              ? `${companionLabel} (optional)`
              : 'Other (optional)',
            maxRows: 2,
          },
        });
      }
    } else if (primary.kind !== 'boolean') {
      children.push({
        type: 'element',
        tag: 'textArea',
        props: {
          formFieldName: fieldName,
          inputPlaceholder: 'Enter answer',
          maxRows: 2,
        },
      });
    }

    fieldNodes.push({
      type: 'element',
      tag: 'stack',
      props: { gap: 'xs' },
      children,
    });
  }

  const showMessage =
    groups.length === 1 ||
    !groups.some(
      ({ primary }) =>
        primary.title === message || primary.description === message,
    );

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'agent', subcommand: 'question' },
    tree: {
      type: 'element',
      tag: 'form',
      props: {
        action: {
          type: 'prompt_answer',
          value: '',
          valuesFromFields: fieldNames,
        },
      },
      children: [
        {
          type: 'element',
          tag: 'stack',
          props: { gap: 'md' },
          children: [
            ...(showMessage ? [textBlock(message)] : []),
            ...fieldNodes,
            {
              type: 'element',
              tag: 'button',
              props: {
                label: 'Answer',
                className: 'web-button',
                tone: 'warning',
                htmlType: 'submit',
              },
            },
          ],
        },
      ],
    },
  };
}

type RequestAcpElicitationProps = {
  sessionId: string;
  params: unknown;
  onChunk: (chunk: AgentStreamChunk) => void;
};

export function requestAcpElicitation({
  sessionId,
  params,
  onChunk,
}: RequestAcpElicitationProps): Promise<AcpElicitationResponse> {
  const parsed = ElicitationParamsSchema.safeParse(params);

  if (
    !parsed.success ||
    (parsed.data.mode !== undefined && parsed.data.mode !== 'form') ||
    !parsed.data.requestedSchema
  ) {
    return Promise.resolve({ action: 'decline' });
  }

  const fields = parseElicitationFields(parsed.data.requestedSchema);

  if (fields.length === 0) {
    return Promise.resolve({ action: 'decline' });
  }

  const requestId = `acp-question:${randomUUID()}`;
  const prompt = buildElicitationPrompt(parsed.data.message, fields);

  return new Promise<AcpElicitationResponse>((resolve) => {
    pendingQuestions.set(requestId, {
      sessionId,
      fields,
      resolve,
    });

    onChunk({
      kind: 'question',
      requestId,
      sessionId,
      prompt,
    });
  });
}

type ReplyAcpQuestionProps = {
  requestId: string;
  answer: string;
};

export function replyAcpQuestion({
  requestId,
  answer,
}: ReplyAcpQuestionProps): void {
  const entry = pendingQuestions.get(requestId);

  if (!entry) {
    throw new Error('ACP question is no longer pending.');
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    throw new Error('Invalid ACP question answer');
  }

  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (item) =>
        Array.isArray(item) && item.every((value) => typeof value === 'string'),
    )
  ) {
    throw new Error('Invalid ACP question answer');
  }

  const content: Record<string, unknown> = {};

  for (let index = 0; index < entry.fields.length; index += 1) {
    const field = entry.fields[index]!;
    const values = parsed[index] ?? [];

    if (values.length === 0) {
      continue;
    }

    if (field.kind === 'string_array') {
      content[field.key] = values;
      continue;
    }

    const first = values[0]!;

    if (field.kind === 'boolean') {
      content[field.key] = first === 'true' || first.toLowerCase() === 'yes';
    } else if (field.kind === 'integer') {
      const numeric = Number.parseInt(first, 10);

      if (!Number.isNaN(numeric)) {
        content[field.key] = numeric;
      }
    } else if (field.kind === 'number') {
      const numeric = Number(first);

      if (Number.isFinite(numeric)) {
        content[field.key] = numeric;
      }
    } else {
      content[field.key] = first;
    }
  }

  pendingQuestions.delete(requestId);
  entry.resolve({ action: 'accept', content });
}

export function cancelAcpQuestionsForSession(sessionId: string): void {
  for (const [requestId, entry] of pendingQuestions) {
    if (entry.sessionId !== sessionId) {
      continue;
    }

    pendingQuestions.delete(requestId);
    entry.resolve({ action: 'cancel' });
  }
}
