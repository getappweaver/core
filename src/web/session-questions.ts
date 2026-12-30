import { ResourceViewV1 } from '@src/capabilities/resource-view.v1';
import { defineCapabilityProvider } from '@src/capabilities/types';
import { capabilityRegistry } from '@src/core/capabilities/registry';
import { NOTIFICATION_INBOX_REFRESH_KEY } from '@src/core/notifications';

import { publishFragmentInvalidation } from './fragment-invalidations';
import type {
  InboxNotification,
  NotificationInbox,
} from './notification-types';
import type { WebNodeRoot } from './ui-schema';

const providerSource = 'appweaver-core/session-questions';
const providerId = `${providerSource}/resource-view/v1`;
const requestPrefix = 'session-question:';

type QuestionInput = {
  owner: string;
  sessionId: string;
  sessionTitle: string | null;
  prompt: WebNodeRoot;
  reply: (answer: string) => void | Promise<void>;
};

type PendingQuestion = QuestionInput & {
  notice: InboxNotification & {
    action: NonNullable<InboxNotification['action']>;
  };
  answering: boolean;
};

const pending = new Map<string, PendingQuestion>();

export function sessionQuestionRefreshKey(sessionId: string): string {
  return `core:session-questions:${sessionId}`;
}

function questionChanged(sessionId: string): void {
  publishFragmentInvalidation(NOTIFICATION_INBOX_REFRESH_KEY);
  publishFragmentInvalidation(sessionQuestionRefreshKey(sessionId));
}

export function openSessionQuestion(input: QuestionInput): {
  id: string;
  prompt: WebNodeRoot;
} {
  const id = `${requestPrefix}${crypto.randomUUID()}`;
  const tree = input.prompt.tree;
  const action = tree.type === 'element' ? tree.props?.action : undefined;

  const prompt: WebNodeRoot =
    tree.type === 'element' && action?.type === 'prompt_answer'
      ? {
          ...input.prompt,
          tree: {
            ...tree,
            props: { ...tree.props, action: { ...action, requestId: id } },
          },
        }
      : input.prompt;

  pending.set(id, {
    ...input,
    prompt,
    answering: false,
    notice: {
      id,
      source: 'Agent',
      title: 'Agent needs your input',
      body: input.sessionTitle || `Session ${input.sessionId}`,
      createdAt: Date.now(),
      dismissible: false,
      action: {
        label: 'Open question',
        address: {
          capability: ResourceViewV1.capability,
          providerId,
          resourceType: 'question',
          resourceId: id,
          surface: 'modal',
        },
      },
      actions: [
        {
          label: 'Open Session',
          action: {
            type: 'command',
            command: 'session',
            subcommand: 'resume',
            arguments: { session_id: input.sessionId },
            options: {},
            surface: 'timeline',
            recordInTimeline: false,
          },
        },
      ],
    },
  });

  questionChanged(input.sessionId);

  return { id, prompt };
}

export function closeSessionQuestion(id: string): void {
  const question = pending.get(id);

  if (question && pending.delete(id)) {
    questionChanged(question.sessionId);
  }
}

export function isSessionQuestionRequest(id: string): boolean {
  return id.startsWith(requestPrefix);
}

type AnswerSessionQuestionProps = { owner: string; id: string; answer: string };

export async function answerSessionQuestion({
  owner,
  id,
  answer,
}: AnswerSessionQuestionProps): Promise<void> {
  const question = pending.get(id);

  if (!question || question.owner !== owner) {
    throw new Error('This question is no longer pending.');
  }

  if (question.answering) {
    throw new Error('An answer is already being sent for this question.');
  }

  question.answering = true;

  try {
    await question.reply(answer);
    closeSessionQuestion(id);
  } finally {
    question.answering = false;
  }
}

export function listSessionQuestionActions(owner: string, sessionId: string) {
  return [...pending.values()]
    .filter(
      (question) =>
        question.owner === owner && question.sessionId === sessionId,
    )
    .map(({ notice }) => notice.action);
}

export function withSessionQuestionNotices(
  owner: string,
  inbox: NotificationInbox,
): NotificationInbox {
  const questions = [...pending.values()]
    .filter((question) => question.owner === owner)
    .map(({ notice }) => notice);

  return {
    count: inbox.count + questions.length,
    items: [...questions, ...inbox.items]
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .slice(0, 50),
  };
}

export function registerSessionQuestionProvider(owner: string): void {
  capabilityRegistry.registerProviders({
    source: {
      type: 'core',
      id: providerSource,
      alias: 'core',
      version: '14.11.1',
      title: 'Agent questions',
      description: 'Open an unanswered question from an agent session.',
      iconUrl: null,
    },
    providers: [
      defineCapabilityProvider({
        contract: ResourceViewV1,
        operations: {
          [ResourceViewV1.operations.open.id]: ({ input, caller }) => {
            const question =
              input.resourceType === 'question' && caller.type === 'core'
                ? pending.get(input.resourceId)
                : undefined;

            const prompt = question?.owner === owner ? question.prompt : null;

            return prompt
              ? { status: 'found' as const, view: prompt }
              : {
                  status: 'not-found' as const,
                  view: {
                    kind: 'ui' as const,
                    version: 1 as const,
                    meta: { command: 'agent', subcommand: 'question' },
                    tree: {
                      type: 'text' as const,
                      value: 'This question is no longer pending.',
                    },
                  },
                };
          },
        },
      }),
    ],
  });
}
