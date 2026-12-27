import type { Accessor } from 'solid-js';
import { For, Match, Show, Switch, createMemo, createSignal } from 'solid-js';

import type { TimelineFileDiff } from '@src/timeline/types';

import { CommandFormCard } from '../../commands/CommandFormCard';
import { registerStoryDomTarget } from '../../story/dom-targets';
import { emitStoryTargetClicked } from '../../story/events';
import type { TimelineItem } from '../../types';
import {
  isChatItem,
  isCommandFormItem,
  isCommandResultItem,
  isDiffItem,
  isDiffSummaryItem,
  isAgentSummaryItem,
  isLayoutSettingsItem,
  isPromptItem,
  isReasoningItem,
  isSystemItem,
  isToolItem,
} from '../../types';
import type { ToolIntervention } from '../../ws-types';

import { ChatMarkdown } from '../ChatMarkdown';
import { DiffPatch } from '../DiffPatch';
import { WebButton } from '../WebButton';

import { TimelineCollapsibleCard } from './TimelineCollapsibleCard';
import { TimelineCommandResultCard } from './TimelineCommandResultCard';
import { TimelinePromptCard } from './TimelinePromptCard';
import { TimelineSpeechButton } from './TimelineSpeechButton';
import type { TimelineViewProps } from './types';

export function TimelineView(props: TimelineViewProps) {
  const itemIds = createMemo(() => props.timeline.map((item) => item.id));

  const itemsById = createMemo(
    () => new Map(props.timeline.map((item) => [item.id, item])),
  );

  return (
    <div
      class="timeline panel"
      classList={{ 'timeline--bottom-fade': props.showBottomFade }}
      ref={(el) => props.setTimelineRef(el)}
    >
      <For each={itemIds()}>
        {(itemId) => (
          <>
            <Show when={itemId === props.firstUnreadId}>
              <div
                class="timeline-unread-divider"
                role="separator"
                aria-label="New messages"
                tabIndex={-1}
              >
                <span>New messages</span>
              </div>
            </Show>
            <TimelineItemSlot
              item={() => itemsById().get(itemId) ?? null}
              viewProps={props}
            />
          </>
        )}
      </For>
    </div>
  );
}

type TimelineItemSlotProps = {
  item: Accessor<TimelineItem | null>;
  viewProps: TimelineViewProps;
};

function TimelineItemSlot(props: TimelineItemSlotProps) {
  const viewProps = props.viewProps;

  return (
    <Show when={props.item()}>
      {(item) => (
        <Switch>
          <Match when={isSystemItem(item())}>
            <TimelineSystemCard
              text={(item() as Extract<TimelineItem, { type: 'system' }>).text}
            />
          </Match>

          <Match when={isChatItem(item())}>
            <TimelineChatEntry
              item={item() as Extract<TimelineItem, { type: 'chat' }>}
              onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
            />
          </Match>

          <Match when={isReasoningItem(item())}>
            <TimelineReasoningCard
              id={(item() as Extract<TimelineItem, { type: 'reasoning' }>).id}
              text={
                (item() as Extract<TimelineItem, { type: 'reasoning' }>).text
              }
              onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
            />
          </Match>

          <Match when={isAgentSummaryItem(item())}>
            <TimelineAgentSummaryCard
              text={
                (item() as Extract<TimelineItem, { type: 'agent_summary' }>)
                  .text
              }
            />
          </Match>

          <Match when={isDiffItem(item())}>
            <TimelineDiffCard
              item={item() as Extract<TimelineItem, { type: 'diff' }>}
              onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
              onRunJsonCommand={viewProps.onRunJsonCommand}
              onRunJsonCommandOutput={viewProps.onRunJsonCommandOutput}
              onReplaceTimelineItem={viewProps.onReplaceTimelineItem}
              onRunWebAction={viewProps.onRunWebAction}
              onAppendSystem={viewProps.onAppendSystem}
            />
          </Match>

          <Match when={isDiffSummaryItem(item())}>
            <TimelineDiffSummaryRow
              summary={
                (item() as Extract<TimelineItem, { type: 'diff_summary' }>)
                  .summary
              }
            />
          </Match>

          <Match when={isToolItem(item())}>
            <Show
              when={
                viewProps.toolInterventions?.[
                  (item() as Extract<TimelineItem, { type: 'tool' }>).tool
                    .callId
                ]
              }
              fallback={
                <TimelineToolCard
                  item={item() as Extract<TimelineItem, { type: 'tool' }>}
                  onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
                  intervention={null}
                  onResolveIntervention={viewProps.onResolveToolIntervention}
                  onOpenToolInvocations={viewProps.onOpenToolInvocations}
                />
              }
            >
              {(intervention) => (
                <TimelineToolCard
                  item={item() as Extract<TimelineItem, { type: 'tool' }>}
                  onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
                  intervention={intervention()}
                  onResolveIntervention={viewProps.onResolveToolIntervention}
                  onOpenToolInvocations={viewProps.onOpenToolInvocations}
                />
              )}
            </Show>
          </Match>

          <Match when={isPromptItem(item())}>
            <TimelinePromptCard
              item={item() as Extract<TimelineItem, { type: 'prompt' }>}
              isWebUiBusy={viewProps.isWebUiBusy}
              getWebEntityPending={viewProps.getWebEntityPending}
              onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
              onRunWebAction={viewProps.onRunWebAction}
              onAppendSystem={viewProps.onAppendSystem}
              currentUserPubkey={viewProps.currentUserPubkey}
            />
          </Match>

          <Match when={isLayoutSettingsItem(item())}>
            <Show when={viewProps.layoutPrefs && viewProps.onUpdateLayoutPrefs}>
              <TimelineLayoutSettingsCard
                item={
                  item() as Extract<TimelineItem, { type: 'layout_settings' }>
                }
                layoutPrefs={viewProps.layoutPrefs!}
                onUpdateLayoutPrefs={viewProps.onUpdateLayoutPrefs!}
                onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
              />
            </Show>
          </Match>

          <Match when={isCommandResultItem(item())}>
            <div
              classList={{
                'timeline-item-visually-hidden':
                  viewProps.isTimelineItemHidden?.(
                    item() as Extract<TimelineItem, { type: 'command_result' }>,
                  ) === true,
              }}
            >
              <TimelineCommandResultCard
                item={
                  item() as Extract<TimelineItem, { type: 'command_result' }>
                }
                onOpenCommand={viewProps.onOpenCommand}
                onRepeatSubcommand={viewProps.onRepeatSubcommand}
                onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
                onReplaceCommandWeb={viewProps.onReplaceCommandWeb}
                isWebUiBusy={viewProps.isWebUiBusy}
                getWebEntityPending={viewProps.getWebEntityPending}
                onRunWebAction={viewProps.onRunWebAction}
                onFileSuggestionInput={viewProps.onFileSuggestionInput}
                onRunJsonCommand={viewProps.onRunJsonCommand}
                onAppendSystem={viewProps.onAppendSystem}
                currentUserPubkey={viewProps.currentUserPubkey}
                dockAvailable={viewProps.dockAvailable}
              />
            </div>
          </Match>

          <Match when={isCommandFormItem(item())}>
            <CommandFormCard
              active={viewProps.activeFormId === item().id}
              formItem={
                item() as Extract<TimelineItem, { type: 'command_form' }>
              }
              onOpenCommand={viewProps.onOpenCommand}
              onRepeatSubcommand={viewProps.onRepeatSubcommand}
              onDeleteTimelineItem={viewProps.onDeleteTimelineItem}
              onUpdateFormValue={viewProps.onUpdateFormValue}
              onSubmitForm={viewProps.onSubmitForm}
            />
          </Match>
        </Switch>
      )}
    </Show>
  );
}

type TimelineLayoutSettingsCardProps = {
  item: Extract<TimelineItem, { type: 'layout_settings' }>;
  layoutPrefs: NonNullable<TimelineViewProps['layoutPrefs']>;
  onUpdateLayoutPrefs: NonNullable<TimelineViewProps['onUpdateLayoutPrefs']>;
  onDeleteTimelineItem: TimelineViewProps['onDeleteTimelineItem'];
};

function TimelineLayoutSettingsCard(props: TimelineLayoutSettingsCardProps) {
  const setDockPosition = (dockPosition: 'left' | 'right' | 'hidden') => {
    props.onUpdateLayoutPrefs((prefs) => ({ ...prefs, dockPosition }));
  };

  const setDockExpandedLimit = (dockExpandedLimit: number) => {
    props.onUpdateLayoutPrefs((prefs) => ({ ...prefs, dockExpandedLimit }));
  };

  return (
    <TimelineCollapsibleCard
      class="card command-card layout-settings-card"
      expandedHeadClass="card-head--timeline-sticky"
      expandedTrailingButtonClass="card-head__control"
      expandedHead={
        <div class="card-head-leading">
          <span>Layout</span>
          <span>Desktop</span>
        </div>
      }
      collapsedHeadSummary={
        <span class="tag card-head__control">
          Layout: {props.layoutPrefs.dockPosition}
        </span>
      }
      dismissAriaLabel="Close layout settings"
      onDismiss={() => props.onDeleteTimelineItem(props.item.id)}
    >
      <div class="layout-settings-panel">
        <div class="layout-settings-group">
          <div class="layout-settings-label">Dock position</div>
          <div class="layout-settings-options" role="radiogroup">
            <WebButton
              type="button"
              class="tag tag-button layout-settings-option"
              classList={{
                'layout-settings-option--active':
                  props.layoutPrefs.dockPosition === 'left',
              }}
              role="radio"
              aria-checked={props.layoutPrefs.dockPosition === 'left'}
              onClick={() => setDockPosition('left')}
            >
              Left {props.layoutPrefs.dockPosition === 'left' ? '✓' : ''}
            </WebButton>
            <WebButton
              type="button"
              class="tag tag-button layout-settings-option"
              classList={{
                'layout-settings-option--active':
                  props.layoutPrefs.dockPosition === 'right',
              }}
              role="radio"
              aria-checked={props.layoutPrefs.dockPosition === 'right'}
              onClick={() => setDockPosition('right')}
            >
              Right {props.layoutPrefs.dockPosition === 'right' ? '✓' : ''}
            </WebButton>
            <WebButton
              type="button"
              class="tag tag-button layout-settings-option"
              classList={{
                'layout-settings-option--active':
                  props.layoutPrefs.dockPosition === 'hidden',
              }}
              role="radio"
              aria-checked={props.layoutPrefs.dockPosition === 'hidden'}
              onClick={() => setDockPosition('hidden')}
            >
              Hidden {props.layoutPrefs.dockPosition === 'hidden' ? '✓' : ''}
            </WebButton>
          </div>
        </div>
        <div class="layout-settings-group">
          <div class="layout-settings-label">Dock open cards</div>
          <div class="layout-settings-options" role="radiogroup">
            {[0, 1, 2, 3].map((limit) => (
              <WebButton
                type="button"
                class="tag tag-button layout-settings-option"
                classList={{
                  'layout-settings-option--active':
                    props.layoutPrefs.dockExpandedLimit === limit,
                }}
                role="radio"
                aria-checked={props.layoutPrefs.dockExpandedLimit === limit}
                onClick={() => setDockExpandedLimit(limit)}
              >
                {limit === 0 ? 'No limit' : `${limit}`}{' '}
                {props.layoutPrefs.dockExpandedLimit === limit ? '✓' : ''}
              </WebButton>
            ))}
          </div>
        </div>
        <label class="layout-settings-checkbox-row">
          <input
            type="checkbox"
            class="checkbox-retro"
            checked={props.layoutPrefs.dockResizable}
            onChange={(event) => {
              const dockResizable = event.currentTarget.checked;

              props.onUpdateLayoutPrefs((prefs) => ({
                ...prefs,
                dockResizable,
              }));
            }}
          />
          <span>Resizable</span>
        </label>
      </div>
    </TimelineCollapsibleCard>
  );
}

type TimelineSystemCardProps = {
  text: string;
};

export function TimelineSystemCard(props: TimelineSystemCardProps) {
  return <div class="card system-card">{props.text}</div>;
}

type TimelineReasoningCardProps = {
  id: string;
  text: string;
  onDeleteTimelineItem: TimelineViewProps['onDeleteTimelineItem'];
};

function TimelineReasoningCard(props: TimelineReasoningCardProps) {
  let cardEl: HTMLDivElement | undefined;

  const [copied, setCopied] = createSignal(false);

  const [speechState, setSpeechState] = createSignal<SpeechSentenceState>({
    active: false,
    sentenceIndex: null,
    sentences: [],
  });

  const [seekSentenceIndex, setSeekSentenceIndex] = createSignal<number | null>(
    null,
  );

  const speechHighlightActive = () => speechState().active;

  const scrollCardToTop = () => {
    cardEl?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  const copyThinking = async () => {
    const text = props.text.trim();

    if (!text) {
      return;
    }

    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <TimelineCollapsibleCard
      class="card chat-card thinking-card"
      ref={(el) => {
        cardEl = el;
      }}
      expandedHeadClass="card-head--timeline-sticky"
      expandedTrailingButtonClass="card-head__control"
      expandedHead={
        <>
          <button
            type="button"
            class="card-head__scroll-ledge"
            tabIndex={-1}
            title="Scroll to top of this reasoning"
            aria-label="Scroll to top of this reasoning"
            onClick={scrollCardToTop}
          />
          <div class="card-head-leading">
            <span class="tag mode-tag card-head__control">reasoning</span>
          </div>
        </>
      }
      expandedHeadToolbar={
        <div
          class="card-head-tree-toolbar"
          role="toolbar"
          aria-label="Reasoning"
        >
          <button
            type="button"
            class={`tag tag-button card-head__control card-head-tree-toolbar-btn card-head-chrome-btn chat-copy-btn${copied() ? ' chat-copy-btn--show-text' : ''}`}
            title={copied() ? 'Copied reasoning' : 'Copy reasoning'}
            aria-label={copied() ? 'Copied reasoning' : 'Copy reasoning'}
            onClick={copyThinking}
          >
            <svg
              class="chat-copy-btn__icon"
              fill="currentColor"
              viewBox="0 0 16 16"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <path
                d="M14 12V2H4V0h12v12h-2zM0 4h12v12H0V4zm2 2v8h8V6H2z"
                fill-rule="evenodd"
              />
            </svg>
            {copied() && <span>copied</span>}
          </button>
          <TimelineSpeechButton
            text={props.text.trim()}
            class="card-head__control card-head-tree-toolbar-btn card-head-speech-btn--manual"
            label="reasoning"
            seekSentenceIndex={seekSentenceIndex()}
            onSeekHandled={() => setSeekSentenceIndex(null)}
            onSentenceState={setSpeechState}
          />
        </div>
      }
      collapsedHeadSummary={
        <span class="tag mode-tag card-head__control">reasoning</span>
      }
      onDismiss={() => props.onDeleteTimelineItem(props.id)}
    >
      <div class="thinking-card-body">
        <ChatMarkdown
          text={props.text}
          role="assistant"
          speechSentences={
            speechHighlightActive() ? speechState().sentences : undefined
          }
          activeSpeechSentenceIndex={
            speechHighlightActive() ? speechState().sentenceIndex : null
          }
          onSpeechSentenceClick={
            speechHighlightActive()
              ? (index) => setSeekSentenceIndex(index)
              : null
          }
        />
      </div>
    </TimelineCollapsibleCard>
  );
}

type TimelineAgentSummaryCardProps = {
  text: string;
};

function TimelineAgentSummaryCard(props: TimelineAgentSummaryCardProps) {
  return <div class="card agent-muted-card">{props.text}</div>;
}

type TimelineChatCardProps = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  onDeleteTimelineItem: TimelineViewProps['onDeleteTimelineItem'];
};

type SpeechSentenceState = {
  active: boolean;
  sentenceIndex: number | null;
  sentences: string[];
};

function splitThinkingBlock(text: string): {
  thinking: string | null;
  output: string;
} {
  const markdownPrefix = '**Thinking:**\n';

  if (text.startsWith(markdownPrefix)) {
    const rest = text.slice(markdownPrefix.length);
    const separator = rest.indexOf('\n\n');

    if (separator < 0) {
      return { thinking: rest, output: '' };
    }

    return {
      thinking: rest.slice(0, separator),
      output: rest.slice(separator + 2),
    };
  }

  const xmlMatch = /^<thinking>\n?([\s\S]*?)\n?<\/thinking>\n*/.exec(text);

  if (xmlMatch) {
    return {
      thinking: xmlMatch[1],
      output: text.slice(xmlMatch[0].length),
    };
  }

  return { thinking: null, output: text };
}

type TimelineChatEntryProps = {
  item: Extract<TimelineItem, { type: 'chat' }>;
  onDeleteTimelineItem: TimelineViewProps['onDeleteTimelineItem'];
};

function TimelineChatEntry(props: TimelineChatEntryProps) {
  const parts = () =>
    props.item.role === 'assistant'
      ? splitThinkingBlock(props.item.text)
      : { thinking: null, output: props.item.text };

  const shouldShowChatCard = () =>
    parts().thinking === null || parts().output.trim().length > 0;

  return (
    <>
      <Show when={parts().thinking !== null}>
        <TimelineReasoningCard
          id={`${props.item.id}-thinking`}
          text={parts().thinking ?? ''}
          onDeleteTimelineItem={() => props.onDeleteTimelineItem(props.item.id)}
        />
      </Show>
      <Show when={shouldShowChatCard()}>
        <TimelineChatCard
          id={props.item.id}
          role={props.item.role}
          text={parts().output}
          onDeleteTimelineItem={props.onDeleteTimelineItem}
        />
      </Show>
    </>
  );
}

export function TimelineChatCard(props: TimelineChatCardProps) {
  let cardEl: HTMLDivElement | undefined;

  const [copied, setCopied] = createSignal(false);

  const [speechState, setSpeechState] = createSignal<SpeechSentenceState>({
    active: false,
    sentenceIndex: null,
    sentences: [],
  });

  const [seekSentenceIndex, setSeekSentenceIndex] = createSignal<number | null>(
    null,
  );

  const speechText = () =>
    props.role === 'assistant' ? props.text.trim() : '';

  const copyText = () => props.text.trim();

  const speechHighlightActive = () =>
    props.role === 'assistant' && speechState().active;

  const scrollCardToTop = () => {
    cardEl?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  const copyReply = async () => {
    const text = copyText();

    if (!text) {
      return;
    }

    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const body = () => (
    <div classList={{ 'chat-card-body': props.role === 'assistant' }}>
      {props.role === 'assistant' ? (
        <ChatMarkdown
          text={props.text}
          role={props.role}
          speechSentences={
            speechHighlightActive() ? speechState().sentences : undefined
          }
          activeSpeechSentenceIndex={
            speechHighlightActive() ? speechState().sentenceIndex : null
          }
          onSpeechSentenceClick={
            speechHighlightActive()
              ? (index) => setSeekSentenceIndex(index)
              : null
          }
        />
      ) : (
        <ChatMarkdown text={props.text} role={props.role} />
      )}
    </div>
  );

  if (props.role !== 'assistant') {
    return <div class="card chat-card user">{body()}</div>;
  }

  return (
    <TimelineCollapsibleCard
      class="card chat-card assistant"
      ref={(el) => {
        cardEl = el;
      }}
      expandedHeadClass="card-head--timeline-sticky"
      expandedTrailingButtonClass="card-head__control"
      expandedHead={
        <>
          <button
            type="button"
            class="card-head__scroll-ledge"
            tabIndex={-1}
            title="Scroll to top of this reply"
            aria-label="Scroll to top of this reply"
            onClick={scrollCardToTop}
          />
          <div class="card-head-leading">
            <span class="tag mode-tag card-head__control">assistant</span>
          </div>
        </>
      }
      expandedHeadToolbar={
        <div class="card-head-tree-toolbar" role="toolbar" aria-label="Reply">
          <button
            type="button"
            class={`tag tag-button card-head__control card-head-tree-toolbar-btn card-head-chrome-btn chat-copy-btn${copied() ? ' chat-copy-btn--show-text' : ''}`}
            title={copied() ? 'Copied reply' : 'Copy reply'}
            aria-label={copied() ? 'Copied reply' : 'Copy reply'}
            onClick={copyReply}
          >
            <svg
              class="chat-copy-btn__icon"
              fill="currentColor"
              viewBox="0 0 16 16"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <path
                d="M14 12V2H4V0h12v12h-2zM0 4h12v12H0V4zm2 2v8h8V6H2z"
                fill-rule="evenodd"
              />
            </svg>
            {copied() && <span>copied</span>}
          </button>
          <TimelineSpeechButton
            text={speechText()}
            class="card-head__control card-head-tree-toolbar-btn card-head-speech-btn--manual"
            label="reply"
            seekSentenceIndex={seekSentenceIndex()}
            onSeekHandled={() => setSeekSentenceIndex(null)}
            onSentenceState={setSpeechState}
          />
        </div>
      }
      collapsedHeadSummary={
        <span class="tag mode-tag card-head__control">assistant</span>
      }
      onDismiss={() => props.onDeleteTimelineItem(props.id)}
    >
      {body()}
    </TimelineCollapsibleCard>
  );
}

type TimelineDiffCardProps = {
  item: Extract<TimelineItem, { type: 'diff' }>;
  onDeleteTimelineItem: TimelineViewProps['onDeleteTimelineItem'];
  onRunJsonCommand: TimelineViewProps['onRunJsonCommand'];
  onRunJsonCommandOutput: TimelineViewProps['onRunJsonCommandOutput'];
  onReplaceTimelineItem: TimelineViewProps['onReplaceTimelineItem'];
  onRunWebAction: TimelineViewProps['onRunWebAction'];
  onAppendSystem: TimelineViewProps['onAppendSystem'];
};

type TimelineDiffSummaryRowProps = {
  summary: Extract<TimelineItem, { type: 'diff_summary' }>['summary'];
};

export function TimelineDiffCard(props: TimelineDiffCardProps) {
  let cardEl: HTMLDivElement | undefined;
  let messageEl: HTMLTextAreaElement | undefined;

  const additions = () =>
    props.item.files.reduce((sum, file) => sum + file.additions, 0);

  const deletions = () =>
    props.item.files.reduce((sum, file) => sum + file.deletions, 0);

  const [openFiles, setOpenFiles] = createSignal(new Set<number>());

  const fileNames = () => props.item.files.map((file) => file.file);

  const diffFileTargetId = (file: string) => `diff-card-file-${file}`;

  const diffFileCheckboxTargetId = (file: string) =>
    `diff-card-file-checkbox-${file}`;

  const [selectedFiles, setSelectedFiles] = createSignal(
    new Set(
      (props.item.meta?.stagedFiles ?? []).filter((file) =>
        fileNames().includes(file),
      ),
    ),
  );

  const [commitMessage, setCommitMessage] = createSignal('');
  const [commitBusy, setCommitBusy] = createSignal(false);
  const [refreshBusy, setRefreshBusy] = createSignal(false);

  const [restoreBusyFile, setRestoreBusyFile] = createSignal<string | null>(
    null,
  );

  const [commitStatus, setCommitStatus] = createSignal<string | null>(null);
  const [copiedFile, setCopiedFile] = createSignal<string | null>(null);

  const workspaceDiff = () => props.item.meta?.origin === 'workspace_diff';
  const scopePath = () => props.item.meta?.scopePath ?? props.item.meta?.title;
  const repositoryPath = () => props.item.meta?.repositoryPath ?? null;
  const selectedCount = () => selectedFiles().size;

  const commitDisabled = () =>
    commitBusy() ||
    selectedCount() === 0 ||
    commitMessage().trim().length === 0;

  const label = () => {
    switch (props.item.meta?.origin) {
      case 'agent_patch':
        return 'diff';
      case 'git_commit':
        return 'commit diff';
      case 'session_diff':
        return 'session diff';
      case 'workspace_diff':
      case null:
      case undefined:
        return 'diff';
    }
  };

  function toggleFile(index: number): void {
    setOpenFiles((prev) => {
      const next = new Set(prev);

      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }

      return next;
    });
  }

  function toggleSelectedFile(file: string): void {
    setSelectedFiles((prev) => {
      const next = new Set(prev);

      if (next.has(file)) {
        next.delete(file);
      } else {
        next.add(file);
      }

      return next;
    });
  }

  async function copyFilePath(file: string): Promise<void> {
    await navigator.clipboard.writeText(file);
    setCopiedFile(file);
    window.setTimeout(() => setCopiedFile(null), 1200);
  }

  function selectAllFiles(): void {
    setSelectedFiles(new Set(fileNames()));
  }

  function selectNoFiles(): void {
    setSelectedFiles(new Set<string>());
  }

  async function refreshDiffCard(): Promise<void> {
    const path = scopePath();

    if (!path) {
      props.onAppendSystem('Cannot refresh diff: missing path.');

      return;
    }

    setRefreshBusy(true);

    try {
      const output = await props.onRunJsonCommandOutput({
        command: 'file',
        subcommand: 'diff',
        payload: {
          arguments: { path },
          options: { timeline: true, repository: repositoryPath() },
        },
      });

      const event = output.timelineEvent?.event;

      if (event?.type !== 'diff') {
        if (output.text?.includes('No git diff available')) {
          props.onDeleteTimelineItem(props.item.id);

          return;
        }

        props.onAppendSystem(
          output.text ?? 'Diff refresh did not return a diff.',
        );

        return;
      }

      props.onReplaceTimelineItem({
        ...props.item,
        files: event.files,
        meta: {
          title: event.title,
          subtitle: event.subtitle,
          origin: event.origin,
          scopePath: event.scopePath ?? null,
          repositoryPath: event.repositoryPath ?? null,
          stagedFiles: event.stagedFiles ?? [],
        },
      });
    } catch (err) {
      props.onAppendSystem(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshBusy(false);
    }
  }

  async function restoreFile(file: string): Promise<void> {
    setRestoreBusyFile(file);
    setCommitStatus(null);

    try {
      const output = await props.onRunJsonCommand({
        command: 'file',
        subcommand: 'restore',
        payload: { file, repositoryPath: repositoryPath() },
      });

      setCommitStatus(output);
      await refreshDiffCard();
    } catch (err) {
      setCommitStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoreBusyFile(null);
    }
  }

  async function commitSelectedFiles(event: SubmitEvent): Promise<void> {
    event.preventDefault();

    if (commitDisabled()) {
      return;
    }

    setCommitBusy(true);
    setCommitStatus(null);

    try {
      const text = await props.onRunJsonCommand({
        command: 'file',
        subcommand: 'commit',
        payload: {
          scopePath: scopePath(),
          repositoryPath: repositoryPath(),
          message: commitMessage(),
          selectedFiles: Array.from(selectedFiles()),
          expectedStagedFiles: props.item.meta?.stagedFiles ?? [],
        },
      });

      setCommitStatus(text);
    } catch (err) {
      setCommitStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setCommitBusy(false);
    }
  }

  function resizeMessageTextarea(): void {
    const el = messageEl;

    if (!el) {
      return;
    }

    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  const head = () => (
    <>
      <span class="tag mode-tag">{label()}</span>
      <Show when={props.item.meta}>
        {(meta) => (
          <>
            <Show when={meta().title}>
              {(title) => <span class="diff-card__summary">{title()}</span>}
            </Show>
            <Show when={meta().subtitle}>
              {(subtitle) => (
                <span class="diff-card__summary">{subtitle()}</span>
              )}
            </Show>
          </>
        )}
      </Show>
      <span class="diff-card__summary">
        {props.item.files.length}{' '}
        {props.item.files.length === 1 ? 'file' : 'files'}
      </span>
      <span class="diff-card__stat diff-card__stat--add">+{additions()}</span>
      <span class="diff-card__stat diff-card__stat--del">-{deletions()}</span>
    </>
  );

  return (
    <TimelineCollapsibleCard
      class="card diff-card"
      ref={(el) => {
        cardEl = el;
      }}
      expandedHeadClass="card-head--timeline-sticky"
      expandedHead={
        <div class="card-head-leading diff-card__head">
          <button
            type="button"
            class="card-head__scroll-ledge"
            tabIndex={-1}
            title="Scroll to top"
            aria-label="Scroll to top"
            onClick={() =>
              cardEl?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }
          />
          {head()}
        </div>
      }
      collapsedHeadSummary={head()}
      onDismiss={() => props.onDeleteTimelineItem(props.item.id)}
    >
      <Show when={workspaceDiff()}>
        <div
          class="diff-card__actions"
          role="toolbar"
          aria-label="Diff actions"
        >
          <button
            type="button"
            class="diff-card__link"
            onClick={selectAllFiles}
          >
            Select all
          </button>
          <button type="button" class="diff-card__link" onClick={selectNoFiles}>
            Select none
          </button>
          <button
            type="button"
            class="diff-card__link"
            disabled={refreshBusy()}
            onClick={() => void refreshDiffCard()}
          >
            {refreshBusy() ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </Show>
      <For each={props.item.files}>
        {(file, index) => (
          <div class="diff-file">
            <div class="diff-file__summary">
              <button
                type="button"
                class="diff-file__toggle"
                data-story-target={diffFileTargetId(file.file)}
                ref={(el) =>
                  registerStoryDomTarget(diffFileTargetId(file.file), el)
                }
                onClick={() => {
                  emitStoryTargetClicked(diffFileTargetId(file.file));
                  toggleFile(index());
                }}
                aria-expanded={openFiles().has(index())}
              >
                <Show when={workspaceDiff()}>
                  <input
                    type="checkbox"
                    class="web-checkbox web-checkbox--retro diff-file__checkbox"
                    data-story-target={diffFileCheckboxTargetId(file.file)}
                    ref={(el) =>
                      registerStoryDomTarget(
                        diffFileCheckboxTargetId(file.file),
                        el,
                      )
                    }
                    checked={selectedFiles().has(file.file)}
                    aria-label={`Include ${file.file} in commit`}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => {
                      event.stopPropagation();
                      toggleSelectedFile(file.file);
                    }}
                  />
                </Show>
                <span class="diff-file__name">{file.file}</span>
                <span class="diff-file__meta">
                  {file.status ?? 'modified'} · +{file.additions} -
                  {file.deletions}
                </span>
              </button>
              <button
                type="button"
                class={`tag tag-button card-head__control card-head-tree-toolbar-btn card-head-chrome-btn chat-copy-btn${copiedFile() === file.file ? ' chat-copy-btn--show-text' : ''}`}
                title={copiedFile() === file.file ? 'Copied path' : 'Copy path'}
                aria-label={
                  copiedFile() === file.file ? 'Copied path' : 'Copy path'
                }
                onClick={() => void copyFilePath(file.file)}
              >
                <svg
                  class="chat-copy-btn__icon"
                  fill="currentColor"
                  viewBox="0 0 16 16"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <path
                    d="M14 12V2H4V0h12v12h-2zM0 4h12v12H0V4zm2 2v8h8V6H2z"
                    fill-rule="evenodd"
                  />
                </svg>
                <Show when={copiedFile() === file.file}>
                  <span>copied</span>
                </Show>
              </button>
            </div>
            <Show when={openFiles().has(index())}>
              <Show when={workspaceDiff()}>
                <div class="diff-file__expanded-actions">
                  <button
                    type="button"
                    class="diff-card__link diff-file__restore"
                    disabled={restoreBusyFile() === file.file}
                    onClick={() => void restoreFile(file.file)}
                  >
                    {restoreBusyFile() === file.file
                      ? 'Restoring…'
                      : 'Restore file'}
                  </button>
                </div>
              </Show>
              <DiffPatch patch={file.patch} file={file.file} />
            </Show>
          </div>
        )}
      </For>
      <Show when={workspaceDiff()}>
        <form class="diff-card__commit-form" onSubmit={commitSelectedFiles}>
          <div class="diff-card__commit-message-row">
            <textarea
              ref={(el) => {
                messageEl = el;
                registerStoryDomTarget('diff-card-commit-message', el);
                resizeMessageTextarea();
              }}
              name="message"
              data-story-target="diff-card-commit-message"
              rows={1}
              value={commitMessage()}
              placeholder="Commit message"
              aria-label="Commit message"
              onInput={(event) => {
                setCommitMessage(event.currentTarget.value);
                resizeMessageTextarea();
              }}
            />
          </div>
          <div class="diff-card__commit-action-row">
            <WebButton
              type="submit"
              class="web-button diff-card__commit-button"
              data-story-target="diff-card-commit-submit"
              ref={(el) =>
                registerStoryDomTarget('diff-card-commit-submit', el)
              }
              disabled={commitDisabled()}
              onClick={() => emitStoryTargetClicked('diff-card-commit-submit')}
            >
              {commitBusy()
                ? 'Committing…'
                : `Commit selected (${selectedCount()})`}
            </WebButton>
          </div>
          <Show when={commitStatus()}>
            {(status) => (
              <div
                class="diff-card__commit-status"
                data-story-target="diff-card-commit-status"
                ref={(el) =>
                  registerStoryDomTarget('diff-card-commit-status', el)
                }
              >
                {status()}
              </div>
            )}
          </Show>
        </form>
      </Show>
    </TimelineCollapsibleCard>
  );
}

function TimelineDiffSummaryRow(props: TimelineDiffSummaryRowProps) {
  return (
    <div class="card tool-card tool-card--completed">
      <div class="tool-card__line" title="Workspace diff summary">
        <span class="tool-card__arrow">→</span>
        <span>
          check git diff:{' '}
          <span class="diff-card__summary">
            {props.summary.fileCount}{' '}
            {props.summary.fileCount === 1 ? 'file' : 'files'}
          </span>{' '}
          <span class="diff-card__stat diff-card__stat--add">
            +{props.summary.additions}
          </span>{' '}
          <span class="diff-card__stat diff-card__stat--del">
            -{props.summary.deletions}
          </span>
        </span>
      </div>
    </div>
  );
}

type TimelineToolCardProps = {
  item: Extract<TimelineItem, { type: 'tool' }>;
  onDeleteTimelineItem: TimelineViewProps['onDeleteTimelineItem'];
  intervention: ToolIntervention | null;
  onResolveIntervention: TimelineViewProps['onResolveToolIntervention'];
  onOpenToolInvocations: TimelineViewProps['onOpenToolInvocations'];
};

type TimelineTool = TimelineToolCardProps['item']['tool'];

function toolStatusLabel(status: TimelineTool['status']): string {
  switch (status) {
    case 'pending':
      return 'wants to use';
    case 'running':
      return 'using';
    case 'completed':
      return 'used';
    case 'error':
      return 'failed';
  }
}

function stringifyToolValue(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return null;
}

function getToolInputValue(tool: TimelineTool, keys: string[]): string | null {
  for (const key of keys) {
    const value = stringifyToolValue(tool.input[key]);

    if (value) {
      return value;
    }
  }

  return null;
}

function toolDisplayName(tool: TimelineTool): string {
  const raw = tool.tool.split('.').at(-1) ?? tool.tool;

  return raw.length > 0 ? raw[0].toUpperCase() + raw.slice(1) : tool.tool;
}

function ToolInterventionControls(props: {
  intervention: ToolIntervention;
  onResolve: NonNullable<TimelineViewProps['onResolveToolIntervention']>;
  onClose: () => void;
}) {
  const [remember, setRemember] = createSignal(false);
  const [output, setOutput] = createSignal(props.intervention.output ?? '');

  const normalizedToolName = () =>
    props.intervention.tool.split('.').at(-1)?.toLowerCase() ??
    props.intervention.tool.toLowerCase();

  const applyPatchFiles = () => {
    const patchText = props.intervention.args.patchText;

    return typeof patchText === 'string'
      ? [
          ...patchText.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm),
        ].map((match) => match[1])
      : [];
  };

  const ruleArgument = () => {
    if (normalizedToolName() === 'apply_patch') {
      const files = applyPatchFiles();

      return files.length > 0 ? { key: '$file', value: files[0] } : null;
    }

    for (const key of [
      'command',
      'pattern',
      'filePath',
      'filepath',
      'path',
      'url',
      'query',
    ]) {
      const value = props.intervention.args[key];

      if (typeof value === 'string' && value.length > 0) {
        return { key, value };
      }
    }

    return null;
  };

  const [rulePattern, setRulePattern] = createSignal(
    ruleArgument()
      ? normalizedToolName() === 'bash'
        ? `${ruleArgument()!.value}*`
        : ruleArgument()!.value
      : '*',
  );

  const toolName = () => {
    const raw =
      props.intervention.tool.split('.').at(-1) ?? props.intervention.tool;

    return raw.length > 0 ? raw[0].toUpperCase() + raw.slice(1) : raw;
  };

  return (
    <div class="tool-intervention">
      <Show when={props.intervention.submitted}>
        <textarea
          class="tool-intervention__output"
          value={props.intervention.output ?? ''}
          rows={5}
          readOnly
        />
        <div class="tool-intervention__actions">
          <WebButton type="button" class="web-button" onClick={props.onClose}>
            Close
          </WebButton>
        </div>
      </Show>
      <Show when={!props.intervention.submitted}>
        <Show when={props.intervention.phase === 'after'}>
          <textarea
            class="tool-intervention__output"
            value={output()}
            rows={5}
            autofocus
            onFocus={(event) => event.currentTarget.select()}
            onInput={(event) => setOutput(event.currentTarget.value)}
          />
        </Show>
        <label class="tool-intervention__remember">
          <input
            type="checkbox"
            class="checkbox-retro"
            checked={remember()}
            onChange={(event) => setRemember(event.currentTarget.checked)}
          />
          <span>Don't ask again for `{toolName()}`</span>
          <input
            type="text"
            class="tool-intervention__rule-pattern"
            value={rulePattern()}
            disabled={!remember() || ruleArgument() === null}
            aria-label={`${toolName()} invocation pattern`}
            title="* matches any characters"
            onInput={(event) => setRulePattern(event.currentTarget.value)}
          />
        </label>
        <div class="tool-intervention__actions">
          <Show
            when={props.intervention.phase === 'before'}
            fallback={
              <>
                <WebButton
                  type="button"
                  class="web-button"
                  onClick={() =>
                    props.onResolve({
                      intervention: props.intervention,
                      action: 'send',
                      output: output(),
                      remember: remember(),
                      ruleArgumentKey: ruleArgument()?.key ?? null,
                      rulePattern: remember() ? rulePattern() : null,
                    })
                  }
                >
                  Send
                </WebButton>
                <WebButton
                  type="button"
                  class="web-button"
                  onClick={() =>
                    props.onResolve({
                      intervention: props.intervention,
                      action: 'stop',
                      output: null,
                      remember: remember(),
                      ruleArgumentKey: ruleArgument()?.key ?? null,
                      rulePattern: remember() ? rulePattern() : null,
                    })
                  }
                >
                  Stop
                </WebButton>
              </>
            }
          >
            <WebButton
              type="button"
              class="web-button"
              onClick={() =>
                props.onResolve({
                  intervention: props.intervention,
                  action: 'continue',
                  output: null,
                  remember: remember(),
                  ruleArgumentKey: ruleArgument()?.key ?? null,
                  rulePattern: remember() ? rulePattern() : null,
                })
              }
            >
              Continue
            </WebButton>
            <WebButton
              type="button"
              class="web-button"
              onClick={() =>
                props.onResolve({
                  intervention: props.intervention,
                  action: 'stop',
                  output: null,
                  remember: remember(),
                  ruleArgumentKey: ruleArgument()?.key ?? null,
                  rulePattern: remember() ? rulePattern() : null,
                })
              }
            >
              Stop
            </WebButton>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function shortenToolTarget(value: string): string {
  const workspaceMarker = '/dm-bot-main/';
  const markerIndex = value.indexOf(workspaceMarker);

  if (markerIndex >= 0) {
    return value.slice(markerIndex + workspaceMarker.length);
  }

  return value;
}

function compactToolSummary(tool: TimelineTool): string {
  if (isAgentTool(tool, 'manage_task') && tool.input.Action === 'list') {
    return 'List agent tasks';
  }

  const name = toolDisplayName(tool);
  const normalizedToolName = tool.tool.split('.').at(-1)?.toLowerCase();

  const path = getToolInputValue(tool, [
    'filePath',
    'filepath',
    'path',
    'file',
  ]);

  const command = getToolInputValue(tool, ['command', 'cmd']);
  const pattern = getToolInputValue(tool, ['pattern', 'query']);
  const url = getToolInputValue(tool, ['url']);
  const extras: string[] = [];

  for (const key of ['offset', 'limit', 'timeout']) {
    const value = stringifyToolValue(tool.input[key]);

    if (value) {
      extras.push(`${key}=${value}`);
    }
  }

  const target =
    command ??
    (normalizedToolName === 'glob' || normalizedToolName === 'grep'
      ? (pattern ?? path)
      : (path ?? pattern)) ??
    url ??
    tool.title;

  const suffix = extras.length > 0 ? ` [${extras.join(', ')}]` : '';

  return target ? `${name} ${shortenToolTarget(target)}${suffix}` : name;
}

function compactToolArrow(tool: TimelineTool): string {
  if (tool.status === 'error') {
    return '×';
  }

  if (
    tool.status === 'completed' &&
    /patch|edit|write/i.test(`${tool.tool} ${tool.title ?? ''}`)
  ) {
    return '←';
  }

  return '→';
}

function isApplyPatchTool(tool: TimelineTool): boolean {
  return tool.tool === 'apply_patch' || tool.tool.endsWith('.apply_patch');
}

function isEditTool(tool: TimelineTool): boolean {
  return tool.tool === 'edit' || tool.tool.endsWith('.edit');
}

function isTodoWriteTool(tool: TimelineTool): boolean {
  return tool.tool === 'todowrite' || tool.tool.endsWith('.todowrite');
}

function isAgentTool(tool: TimelineTool, name: string): boolean {
  return (
    tool.tool === name ||
    (tool.tool === 'other' && tool.title === `Run ${name}`)
  );
}

type TodoWriteItem = {
  content: string;
  status: string;
  priority: string | null;
};

function parseTodoWriteItems(tool: TimelineTool): TodoWriteItem[] {
  const todos = tool.input.todos;

  if (!Array.isArray(todos)) {
    return [];
  }

  return todos
    .map((todo): TodoWriteItem | null => {
      if (!todo || typeof todo !== 'object') {
        return null;
      }

      const rec = todo as Record<string, unknown>;

      if (typeof rec.content !== 'string' || typeof rec.status !== 'string') {
        return null;
      }

      return {
        content: rec.content,
        status: rec.status,
        priority: typeof rec.priority === 'string' ? rec.priority : null,
      };
    })
    .filter((todo): todo is TodoWriteItem => todo !== null);
}

function parseAgentSteps(tool: TimelineTool): TodoWriteItem[] {
  const steps = tool.input.steps;

  if (!Array.isArray(steps)) {
    return [];
  }

  return steps.flatMap((step): TodoWriteItem[] => {
    if (!step || typeof step !== 'object') {
      return [];
    }

    const { title, status } = step as Record<string, unknown>;

    if (
      typeof title !== 'string' ||
      !title.trim() ||
      (status !== 'done' && status !== 'in_progress' && status !== 'pending')
    ) {
      return [];
    }

    return [
      {
        content: title,
        status: status === 'done' ? 'completed' : status,
        priority: null,
      },
    ];
  });
}

function todoStatusMarker(status: string): string {
  switch (status) {
    case 'completed':
      return '✓';
    case 'in_progress':
      return '◐';
    case 'cancelled':
      return '×';
    case 'pending':
    default:
      return '○';
  }
}

function TimelineTodoWriteCard(props: { tool: TimelineTool }) {
  const isSteps = () => isAgentTool(props.tool, 'update_steps');

  const todos = () =>
    isSteps() ? parseAgentSteps(props.tool) : parseTodoWriteItems(props.tool);

  return (
    <Show
      when={props.tool.status === 'completed' && todos().length > 0}
      fallback={
        <div class={`card tool-card tool-card--${props.tool.status}`}>
          <div
            class="tool-card__line"
            title={toolStatusLabel(props.tool.status)}
          >
            <span class="tool-card__arrow">~</span>
            <span>{isSteps() ? 'Updating steps...' : 'Updating todos...'}</span>
          </div>
        </div>
      }
    >
      <div class="card todo-tool-card">
        <div class="todo-tool-card__head">
          <span class="tag mode-tag">{isSteps() ? 'steps' : 'todos'}</span>
          <span class="diff-card__summary">
            {todos().length} {todos().length === 1 ? 'item' : 'items'}
          </span>
        </div>
        <div class="todo-tool-card__list">
          <For each={todos()}>
            {(todo) => (
              <div
                class="todo-tool-card__item"
                classList={{
                  'todo-tool-card__item--completed':
                    todo.status === 'completed',
                  'todo-tool-card__item--in-progress':
                    todo.status === 'in_progress',
                  'todo-tool-card__item--cancelled':
                    todo.status === 'cancelled',
                }}
              >
                <span class="todo-tool-card__marker">
                  {todoStatusMarker(todo.status)}
                </span>
                <span class="todo-tool-card__content">{todo.content}</span>
                <Show when={todo.priority}>
                  {(priority) => (
                    <span class="todo-tool-card__priority">{priority()}</span>
                  )}
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}

function applyPatchStatus(header: string): TimelineFileDiff['status'] {
  if (header === 'Add') {
    return 'added';
  }

  if (header === 'Delete') {
    return 'deleted';
  }

  return 'modified';
}

function countPatchAdditions(lines: string[]): number {
  return lines.filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .length;
}

function countPatchDeletions(lines: string[]): number {
  return lines.filter((line) => line.startsWith('-') && !line.startsWith('---'))
    .length;
}

function getApplyPatchText(tool: TimelineTool): string | null {
  return getToolInputValue(tool, ['patchText', 'patch', 'diff']);
}

function getToolInputString(tool: TimelineTool, keys: string[]): string | null {
  for (const key of keys) {
    const value = tool.input[key];

    if (typeof value === 'string') {
      return value;
    }
  }

  return null;
}

function parseApplyPatchFiles(tool: TimelineTool): TimelineFileDiff[] {
  const patchText = getApplyPatchText(tool);

  if (!patchText) {
    return [];
  }

  const files: TimelineFileDiff[] = [];
  let current: {
    file: string;
    status: TimelineFileDiff['status'];
    lines: string[];
  } | null = null;

  function flushCurrent(): void {
    if (!current) {
      return;
    }

    files.push({
      file: current.file,
      patch: current.lines.join('\n'),
      additions: countPatchAdditions(current.lines),
      deletions: countPatchDeletions(current.lines),
      status: current.status,
    });
  }

  for (const line of patchText.split('\n')) {
    const fileHeader = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);

    if (fileHeader) {
      flushCurrent();

      current = {
        file: fileHeader[2] ?? '',
        status: applyPatchStatus(fileHeader[1] ?? 'Update'),
        lines: [],
      };

      continue;
    }

    if (
      line === '*** Begin Patch' ||
      line === '*** End Patch' ||
      line.startsWith('*** Move to:')
    ) {
      continue;
    }

    current?.lines.push(line);
  }

  flushCurrent();

  return files.filter((file) => file.file.length > 0);
}

function changedLines(value: string): string[] {
  return value.length === 0 ? [] : value.split('\n');
}

function parseEditToolFiles(tool: TimelineTool): TimelineFileDiff[] {
  const file = getToolInputValue(tool, [
    'filePath',
    'filepath',
    'path',
    'file',
  ]);

  const before = getToolInputString(tool, [
    'oldString',
    'old_string',
    'oldText',
    'before',
  ]);

  const after = getToolInputString(tool, [
    'newString',
    'new_string',
    'newText',
    'after',
  ]);

  if (!file || before === null || after === null || before === after) {
    return [];
  }

  const deleted = changedLines(before);
  const added = changedLines(after);

  const patch = [
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${deleted.length} +1,${added.length} @@`,
    ...deleted.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ].join('\n');

  return [
    {
      file,
      patch,
      additions: added.length,
      deletions: deleted.length,
      status: 'modified',
    },
  ];
}

function parseToolPatchFiles(tool: TimelineTool): TimelineFileDiff[] {
  if (tool.files?.length) {
    return tool.files;
  }

  if (isApplyPatchTool(tool)) {
    return parseApplyPatchFiles(tool);
  }

  return isEditTool(tool) ? parseEditToolFiles(tool) : [];
}

function TimelinePreparingPatchToolCard(props: { tool: TimelineTool }) {
  return (
    <div class={`card tool-card tool-card--${props.tool.status}`}>
      <div class="tool-card__line" title={toolStatusLabel(props.tool.status)}>
        <span class="tool-card__arrow">~</span>
        <span>Preparing patch...</span>
      </div>
    </div>
  );
}

function TimelineGenericToolCard(props: { tool: TimelineTool }) {
  const output = () =>
    [...new Set([props.tool.error, props.tool.output].filter(Boolean))].join(
      '\n\n',
    );

  const summary = () => (
    <>
      <span class="tool-card__arrow">{compactToolArrow(props.tool)}</span>
      <span>{compactToolSummary(props.tool)}</span>
    </>
  );

  return (
    <div class={`card tool-card tool-card--${props.tool.status}`}>
      <Show
        when={output()}
        fallback={
          <div
            class="tool-card__line"
            title={toolStatusLabel(props.tool.status)}
          >
            {summary()}
          </div>
        }
      >
        {(visibleOutput) => (
          <details class="tool-card__details">
            <summary
              class="tool-card__line tool-card__line--expandable"
              title={`${toolStatusLabel(props.tool.status)}; show output`}
            >
              {summary()}
            </summary>
            <pre class="tool-card__output">{visibleOutput()}</pre>
          </details>
        )}
      </Show>
    </div>
  );
}

export function TimelineToolCard(props: TimelineToolCardProps) {
  const tool = () => props.item.tool;
  const [submittedPanelOpen, setSubmittedPanelOpen] = createSignal(false);

  const patchFiles = createMemo(() =>
    tool().status === 'completed' ? parseToolPatchFiles(tool()) : [],
  );

  if (props.intervention && props.onResolveIntervention) {
    if (props.intervention.matchedRuleId) {
      return (
        <div class={`card tool-card tool-card--${tool().status}`}>
          <div class="tool-card__line" title={toolStatusLabel(tool().status)}>
            <span class="tool-card__arrow">{compactToolArrow(tool())}</span>
            <span>{compactToolSummary(tool())}</span>
            <button
              type="button"
              class="tool-intervention__reopen tool-intervention__reopen--rule"
              onClick={props.onOpenToolInvocations}
              aria-label="Open matched tool invocation rule"
              title={`Matched rule: ${props.intervention.matchedRulePattern ?? 'exact arguments'}`}
            >
              ...
            </button>
          </div>
        </div>
      );
    }

    return (
      <div class={`card tool-card tool-card--${tool().status}`}>
        <div class="tool-card__line" title={toolStatusLabel(tool().status)}>
          <span class="tool-card__arrow">{compactToolArrow(tool())}</span>
          <span>{compactToolSummary(tool())}</span>
          <Show when={props.intervention.submitted}>
            <button
              type="button"
              class="tool-intervention__reopen"
              onClick={() => setSubmittedPanelOpen((open) => !open)}
              aria-label="Show submitted tool output"
              title="Show submitted tool output"
            >
              ...
            </button>
          </Show>
        </div>
        <Show when={!props.intervention.submitted || submittedPanelOpen()}>
          <ToolInterventionControls
            intervention={props.intervention}
            onResolve={props.onResolveIntervention}
            onClose={() => setSubmittedPanelOpen(false)}
          />
        </Show>
      </div>
    );
  }

  return (
    <Switch fallback={<TimelineGenericToolCard tool={tool()} />}>
      <Match when={isApplyPatchTool(tool()) && tool().status !== 'completed'}>
        <TimelinePreparingPatchToolCard tool={tool()} />
      </Match>
      <Match
        when={
          isTodoWriteTool(tool()) ||
          (isAgentTool(tool(), 'update_steps') &&
            tool().status !== 'error' &&
            parseAgentSteps(tool()).length > 0)
        }
      >
        <TimelineTodoWriteCard tool={tool()} />
      </Match>
      <Match when={patchFiles().length > 0}>
        <For each={patchFiles()}>
          {(file, index) => (
            <TimelineDiffCard
              item={{
                id: `${props.item.id}-patch-${index()}`,
                createdAt: props.item.createdAt,
                source: props.item.source,
                type: 'diff',
                files: [file],
                meta: {
                  title: tool().files?.length
                    ? (tool().title ?? 'Patch')
                    : 'Patch',
                  subtitle: null,
                  origin: 'agent_patch',
                },
              }}
              onDeleteTimelineItem={props.onDeleteTimelineItem}
              onRunJsonCommand={async () =>
                'Commit unavailable for patch previews.'
              }
              onRunJsonCommandOutput={async () => ({
                text: 'Refresh unavailable for patch previews.',
                web: null,
                clientView: null,
                timelineEvent: null,
              })}
              onReplaceTimelineItem={() => {}}
              onRunWebAction={() => {}}
              onAppendSystem={() => {}}
            />
          )}
        </For>
      </Match>
    </Switch>
  );
}
