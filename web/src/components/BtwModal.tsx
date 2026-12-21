import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from 'solid-js';

import type { WebAction, WebNodeRoot } from '@src/web/ui-schema';

import type {
  RunWebActionParams,
  SplitCommandOutput,
  WebEntityPendingState,
} from '../commands/types';
import { Composer } from '../composer/components/Composer';
import { ComposerWorkingButton } from '../composer/components/ComposerWorkingButton';
import {
  COMPOSER_RESIZER_HEIGHT_PX,
  MIN_COMPOSER_HEIGHT_PX,
  MIN_TIMELINE_HEIGHT_PX,
  type LayoutPrefs,
} from '../layout/desktopLayoutPrefs';
import { splitPromptPayload } from '../socket/dispatch';
import type { PendingRequest } from '../socket/types';
import type { TimelineItem } from '../types';

import { ModalHeaderActions } from './ModalHeaderActions';
import { TimelineView } from './timeline/TimelineView';
import { useModalDrag } from './useModalDrag';
import { useModalMaximize } from './useModalMaximize';
import { WebButton } from './WebButton';

export type BtwModalProps = {
  parentSessionId: string;
  parentSessionTitle: string | null;
  initialPrompt: string | null;
  wsConnected: () => boolean;
  touchPrimaryInput: () => boolean;
  currentUserPubkey: () => string | null;
  dockAvailable: () => boolean;
  layoutPrefs: () => LayoutPrefs;
  onUpdateLayoutPrefs: (updater: (prefs: LayoutPrefs) => LayoutPrefs) => void;
  isWebUiBusy: (sourceId: string) => boolean;
  getWebEntityPending: (
    sourceId: string,
    entityKey: string,
  ) => WebEntityPendingState;
  pendingRequests: Map<string, PendingRequest>;
  sendSocketMessage: (message: unknown) => void;
  createId: () => string;
  permissionsBySession: () => Record<
    string,
    Array<{ requestId: string; prompt: WebNodeRoot }>
  >;
  onRunWebAction: (action: WebAction, params?: RunWebActionParams) => void;
  onRunJsonCommand: (props: {
    command: string;
    subcommand: string;
    payload: unknown;
  }) => Promise<string>;
  onRunJsonCommandOutput: (props: {
    command: string;
    subcommand: string;
    payload: unknown;
  }) => Promise<SplitCommandOutput>;
  onForkCreated: (sessionId: string) => void;
  onOpenSession: (sessionId: string) => void;
  onClose: () => void;
};

function deriveForkTitle(prompt: string): string {
  const normalized = prompt.trim().replace(/\s+/g, ' ');

  if (!normalized) {
    return 'btw fork';
  }

  const chars = Array.from(`btw: ${normalized}`);

  return chars.length <= 30
    ? chars.join('')
    : `${chars.slice(0, 29).join('')}…`;
}

export function BtwModal(props: BtwModalProps): JSX.Element {
  const [forkedSessionId, setForkedSessionId] = createSignal<string | null>(
    null,
  );

  const [forkedTitle, setForkedTitle] = createSignal<string | null>(null);
  const [forking, setForking] = createSignal(false);
  const [working, setWorking] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const [scrolledAway, setScrolledAway] = createSignal(false);

  const [composerHeightPx, setComposerHeightPx] = createSignal<number | null>(
    null,
  );

  const parentLabel = () =>
    props.parentSessionTitle?.trim() ||
    `Session ${props.parentSessionId.slice(0, 8)}`;

  const [items, setItems] = createSignal<TimelineItem[]>([
    {
      id: props.createId(),
      type: 'system',
      text: `Forked from ${parentLabel()} — full context and normal tools.`,
    },
  ]);

  let modalEl: HTMLDivElement | undefined;
  let headerEl: HTMLDivElement | undefined;
  let chatShellEl: HTMLDivElement | undefined;
  let composerShellEl: HTMLDivElement | undefined;
  let timelineEl: HTMLDivElement | undefined;
  let inputEl: HTMLTextAreaElement | undefined;
  let disposed = false;
  let composerResizeState: {
    startClientY: number;
    startHeightPx: number;
    minHeightPx: number;
    maxHeightPx: number;
  } | null = null;

  function updateComposerResize(event: PointerEvent): void {
    if (!composerResizeState) {
      return;
    }

    const deltaY = composerResizeState.startClientY - event.clientY;

    const nextHeightPx = Math.min(
      composerResizeState.maxHeightPx,
      Math.max(
        composerResizeState.minHeightPx,
        Math.round(composerResizeState.startHeightPx + deltaY),
      ),
    );

    setComposerHeightPx(nextHeightPx);
  }

  function finishComposerResize(): void {
    if (!composerResizeState) {
      return;
    }

    composerResizeState = null;
    document.body.classList.remove('composer-resizing');
    window.removeEventListener('pointermove', updateComposerResize);
    window.removeEventListener('pointerup', finishComposerResize);
    window.removeEventListener('pointercancel', finishComposerResize);
  }

  function startComposerResize(event: PointerEvent): void {
    if (
      (event.pointerType === 'mouse' && event.button !== 0) ||
      !chatShellEl ||
      !composerShellEl
    ) {
      return;
    }

    event.preventDefault();

    const maxHeightPx = Math.max(
      MIN_COMPOSER_HEIGHT_PX,
      chatShellEl.clientHeight -
        COMPOSER_RESIZER_HEIGHT_PX -
        MIN_TIMELINE_HEIGHT_PX,
    );

    const minHeightPx = Math.min(maxHeightPx, MIN_COMPOSER_HEIGHT_PX);

    composerResizeState = {
      startClientY: event.clientY,
      startHeightPx: composerShellEl.getBoundingClientRect().height,
      minHeightPx,
      maxHeightPx,
    };

    document.body.classList.add('composer-resizing');
    window.addEventListener('pointermove', updateComposerResize);
    window.addEventListener('pointerup', finishComposerResize);
    window.addEventListener('pointercancel', finishComposerResize);
  }

  async function openSessionInMainView(): Promise<void> {
    if (forking() || !props.wsConnected()) {
      return;
    }

    const existing = forkedSessionId();

    if (existing) {
      props.onOpenSession(existing);
      props.onClose();

      return;
    }

    try {
      const id = await ensureForkedSession(draft());

      if (!disposed) {
        props.onOpenSession(id);
        props.onClose();
      }
    } catch (error) {
      if (!disposed) {
        appendItem({
          id: props.createId(),
          type: 'system',
          text:
            error instanceof Error ? error.message : 'Could not fork session.',
        });
      }
    }
  }

  const { maximized, toggleMaximized, backdropStyle } = useModalMaximize(true);

  const { dragging, draggable, modalStyle, outlineStyle, onHeaderPointerDown } =
    useModalDrag({
      maximized,
      modalRef: () => modalEl,
      headerRef: () => headerEl,
    });

  const activePermissions = createMemo<TimelineItem[]>(() => {
    const id = forkedSessionId();

    if (!id) {
      return [];
    }

    return (props.permissionsBySession()[id] ?? []).map(
      ({ requestId, prompt }) => ({
        id: requestId,
        type: 'prompt' as const,
        requestId,
        text: null,
        web: prompt,
      }),
    );
  });

  const renderedTimeline = createMemo<TimelineItem[]>(() => [
    ...items(),
    ...activePermissions(),
  ]);

  const scrollToBottom = () => {
    if (!timelineEl || scrolledAway()) {
      return;
    }

    queueMicrotask(() => {
      if (timelineEl) {
        timelineEl.scrollTop = timelineEl.scrollHeight;
      }
    });
  };

  createEffect(() => {
    renderedTimeline();
    scrollToBottom();
  });

  onMount(() => {
    const onScroll = (): void => {
      if (!timelineEl) {
        return;
      }

      const distanceFromBottom =
        timelineEl.scrollHeight -
        timelineEl.scrollTop -
        timelineEl.clientHeight;

      setScrolledAway(distanceFromBottom > 48);
    };

    const el = timelineEl;
    el?.addEventListener('scroll', onScroll, { passive: true });

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && draft().trim().length === 0) {
        event.preventDefault();
        props.onClose();
      }
    }

    document.addEventListener('keydown', onKeyDown, true);

    onCleanup(() => {
      disposed = true;
      finishComposerResize();
      el?.removeEventListener('scroll', onScroll);
      document.removeEventListener('keydown', onKeyDown, true);
    });

    const initial = props.initialPrompt?.trim() ?? '';

    if (initial.length > 0) {
      void sendMessage(initial);
    } else {
      queueMicrotask(() => inputEl?.focus({ preventScroll: true }));
    }
  });

  function appendItem(item: TimelineItem): void {
    setItems((prev) => [...prev, item]);
  }

  function ensureForkedSession(promptText: string): Promise<string> {
    const existing = forkedSessionId();

    if (existing) {
      return Promise.resolve(existing);
    }

    return new Promise<string>((resolve, reject) => {
      const requestId = props.createId();
      setForking(true);

      props.pendingRequests.set(requestId, {
        suppressErrorUi: true,
        onDone: (done) => {
          setForking(false);

          if (!done.forkedSessionId) {
            reject(new Error('Server did not return a forked session ID.'));

            return;
          }

          setForkedSessionId(done.forkedSessionId);
          setForkedTitle(done.forkedSessionTitle ?? null);
          props.onForkCreated(done.forkedSessionId);
          resolve(done.forkedSessionId);
        },
        onError: (err) => {
          setForking(false);
          reject(new Error(err.message));
        },
      });

      try {
        props.sendSocketMessage({
          type: 'fork_session',
          requestId,
          sessionId: props.parentSessionId,
          title: deriveForkTitle(promptText),
        });
      } catch (error) {
        props.pendingRequests.delete(requestId);
        setForking(false);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async function sendMessage(rawText: string): Promise<void> {
    const text = rawText.trim();

    if (!text || forking() || working() || !props.wsConnected()) {
      return;
    }

    setDraft('');
    setScrolledAway(false);
    appendItem({ id: props.createId(), type: 'chat', role: 'user', text });

    let sessionId: string;

    try {
      sessionId = await ensureForkedSession(text);
    } catch (error) {
      if (!disposed) {
        appendItem({
          id: props.createId(),
          type: 'system',
          text:
            error instanceof Error ? error.message : 'Could not fork session.',
        });
      }

      return;
    }

    if (disposed) {
      return;
    }

    const requestId = props.createId();
    let assistantItemId: string | null = null;
    let reasoningItemId: string | null = null;
    let receivedTextDelta = false;

    setWorking(true);

    props.pendingRequests.set(requestId, {
      suppressErrorUi: true,
      onPrompt: (message) => {
        if (disposed) {
          return;
        }

        const split = splitPromptPayload(message.prompt);

        appendItem({
          id: message.timelineEventId ?? props.createId(),
          type: 'prompt',
          requestId: message.promptRequestId ?? message.requestId,
          text: split.text,
          web: split.web,
        });
      },
      onStreamChunk: (message) => {
        if (disposed || message.sessionId !== sessionId) {
          return;
        }

        const chunk = message.chunk;

        if (chunk.kind === 'text_delta') {
          receivedTextDelta = true;
          reasoningItemId = null;

          if (!assistantItemId) {
            assistantItemId = props.createId();

            appendItem({
              id: assistantItemId,
              type: 'chat',
              role: 'assistant',
              text: chunk.text,
            });
          } else {
            const targetId = assistantItemId;

            setItems((prev) =>
              prev.map((item) =>
                item.id === targetId &&
                item.type === 'chat' &&
                item.role === 'assistant'
                  ? { ...item, text: item.text + chunk.text }
                  : item,
              ),
            );
          }

          return;
        }

        if (chunk.kind === 'reasoning_delta') {
          assistantItemId = null;

          if (!reasoningItemId) {
            reasoningItemId = props.createId();

            appendItem({
              id: reasoningItemId,
              type: 'reasoning',
              text: chunk.text,
            });
          } else {
            const targetId = reasoningItemId;

            setItems((prev) =>
              prev.map((item) =>
                item.id === targetId && item.type === 'reasoning'
                  ? { ...item, text: item.text + chunk.text }
                  : item,
              ),
            );
          }

          return;
        }

        if (chunk.kind === 'summary') {
          assistantItemId = null;
          reasoningItemId = null;
          const summaryId = `${requestId}-summary-${chunk.id}`;

          setItems((prev) =>
            prev.some((item) => item.id === summaryId)
              ? prev
              : [
                  ...prev,
                  {
                    id: summaryId,
                    type: 'agent_summary',
                    text: chunk.text,
                  },
                ],
          );

          return;
        }

        if (chunk.kind === 'tool') {
          assistantItemId = null;
          reasoningItemId = null;
          const toolItemId = `${requestId}-tool-${chunk.tool.id}`;

          setItems((prev) => {
            const exists = prev.some((item) => item.id === toolItemId);

            if (exists) {
              return prev.map((item) =>
                item.id === toolItemId && item.type === 'tool'
                  ? { ...item, tool: chunk.tool }
                  : item,
              );
            }

            return [
              ...prev,
              { id: toolItemId, type: 'tool', tool: chunk.tool },
            ];
          });

          return;
        }

        if (chunk.kind === 'error') {
          assistantItemId = null;
          reasoningItemId = null;

          appendItem({
            id: props.createId(),
            type: 'system',
            text: chunk.message,
          });
        }
      },
      onChatResult: (message) => {
        if (disposed || receivedTextDelta || !message.output.trim()) {
          return;
        }

        appendItem({
          id: props.createId(),
          type: 'chat',
          role: 'assistant',
          text: message.output,
        });
      },
      onDone: () => {
        if (disposed) {
          return;
        }

        setWorking(false);
        props.onForkCreated(sessionId);
        queueMicrotask(() => inputEl?.focus({ preventScroll: true }));
      },
      onError: (err) => {
        if (disposed) {
          return;
        }

        setWorking(false);

        appendItem({
          id: props.createId(),
          type: 'system',
          text: err.message,
        });
      },
    });

    try {
      props.sendSocketMessage({
        type: 'chat',
        requestId,
        timelineId: sessionId,
        sessionId,
        content: text,
      });
    } catch (error) {
      props.pendingRequests.delete(requestId);
      setWorking(false);

      appendItem({
        id: props.createId(),
        type: 'system',
        text: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function stopCurrentTurn(): void {
    const sessionId = forkedSessionId();

    if (!sessionId || !working()) {
      return;
    }

    try {
      props.sendSocketMessage({
        type: 'cancel_chat',
        requestId: props.createId(),
        sessionId,
      });
    } catch {
      // Ignore cancel send errors when disconnected.
    }
  }

  function handleWebAction(
    action: WebAction,
    params?: RunWebActionParams,
  ): void {
    if (
      action.type === 'prompt_answer' &&
      !action.requestId &&
      params?.promptRequestId
    ) {
      const promptRequestId = params.promptRequestId;

      setItems((prev) =>
        prev.filter(
          (item) =>
            !(item.type === 'prompt' && item.requestId === promptRequestId),
        ),
      );

      props.sendSocketMessage({
        type: 'prompt_answer',
        requestId: promptRequestId,
        answer: action.value,
      });

      return;
    }

    props.onRunWebAction(action, params);
  }

  return (
    <div
      class="modal-backdrop"
      classList={{ 'modal-backdrop--maximized': maximized() }}
      style={backdropStyle()}
      role="dialog"
      aria-modal="true"
      aria-label="btw session fork"
    >
      <div
        ref={(el) => {
          modalEl = el;
        }}
        class="modal panel btw-modal"
        classList={{ 'modal--maximized': maximized() }}
        style={modalStyle()}
      >
        <div
          ref={(el) => {
            headerEl = el;
          }}
          class="modal-header btw-modal__header"
          classList={{
            'modal-header--draggable': draggable(),
            'modal-header--dragging': dragging(),
          }}
          onPointerDown={onHeaderPointerDown}
        >
          <span class="modal-title btw-modal__title">
            <span>btw</span>
            <span class="btw-modal__subtitle">
              {(forkedTitle() ?? parentLabel()).replace(/^btw\s*[:·-]\s*/i, '')}
            </span>
          </span>
          <ModalHeaderActions
            maximized={maximized()}
            onToggleMaximize={toggleMaximized}
            onClose={props.onClose}
            closeAriaLabel="Close"
            closeGlyph="✕"
            extraActions={
              <WebButton
                type="button"
                class="close-btn"
                disabled={forking() || !props.wsConnected()}
                onClick={() => {
                  void openSessionInMainView();
                }}
                aria-label="Open session"
                title="Open session"
              >
                ↗
              </WebButton>
            }
          />
        </div>

        <div class="modal-body btw-modal__body">
          <div
            ref={(el) => {
              chatShellEl = el;
            }}
            class="chat-shell btw-modal__shell"
            style={
              composerHeightPx() !== null
                ? `--composer-shell-height:clamp(${MIN_COMPOSER_HEIGHT_PX}px, ${composerHeightPx()}px, calc(100% - ${COMPOSER_RESIZER_HEIGHT_PX + MIN_TIMELINE_HEIGHT_PX}px))`
                : undefined
            }
          >
            <TimelineView
              activeFormId={null}
              timeline={renderedTimeline()}
              firstUnreadId={null}
              showBottomFade={scrolledAway()}
              setTimelineRef={(el) => {
                timelineEl = el;
              }}
              onOpenCommand={() => undefined}
              onRepeatSubcommand={() => undefined}
              onDeleteTimelineItem={(itemId) =>
                setItems((prev) => prev.filter((item) => item.id !== itemId))
              }
              onReplaceCommandWeb={() => undefined}
              onAppendSystem={(text) =>
                appendItem({ id: props.createId(), type: 'system', text })
              }
              currentUserPubkey={props.currentUserPubkey()}
              isWebUiBusy={props.isWebUiBusy}
              getWebEntityPending={props.getWebEntityPending}
              onRunWebAction={handleWebAction}
              onRunJsonCommand={props.onRunJsonCommand}
              onRunJsonCommandOutput={props.onRunJsonCommandOutput}
              onReplaceTimelineItem={(next) =>
                setItems((prev) =>
                  prev.map((item) => (item.id === next.id ? next : item)),
                )
              }
              onUpdateFormValue={() => undefined}
              onSubmitForm={() => undefined}
              layoutPrefs={props.layoutPrefs()}
              dockAvailable={props.dockAvailable()}
              onUpdateLayoutPrefs={props.onUpdateLayoutPrefs}
            />
            <div
              class="composer-resizer"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize composer"
              onPointerDown={startComposerResize}
            />
            <div
              ref={(el) => {
                composerShellEl = el;
              }}
              class="composer-shell"
              classList={{
                'composer-shell--resized': composerHeightPx() !== null,
              }}
            >
              <Composer
                inputId="btw-composer-input"
                hideCommandLauncher
                placeholder={
                  forkedSessionId()
                    ? 'Follow up in this fork'
                    : 'Ask a side question'
                }
                setInputRef={(el) => {
                  inputEl = el;
                }}
                value={draft()}
                fillHeight={composerHeightPx() !== null}
                showSendButton={props.touchPrimaryInput()}
                onOpenPalette={() => undefined}
                onSend={() => {
                  if (draft().trim().length > 0) {
                    void sendMessage(draft());
                  }

                  inputEl?.blur();
                }}
                onInput={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.defaultPrevented || props.touchPrimaryInput()) {
                    return;
                  }

                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.isComposing
                  ) {
                    event.preventDefault();

                    if (draft().trim().length > 0) {
                      void sendMessage(draft());
                    }
                  }
                }}
                footer={
                  <div class="composer-meta">
                    <ComposerWorkingButton
                      working={forking() || working()}
                      runStatus="idle"
                      phase={forking() || working() ? 'working' : 'idle'}
                      pauseAvailable={false}
                      onStop={stopCurrentTurn}
                      onPause={() => undefined}
                      onContinue={() => undefined}
                    />
                    <span class="composer-meta-text composer-meta-text--muted composer-meta-text--context">
                      {forking()
                        ? 'forking…'
                        : forkedSessionId()
                          ? 'forked'
                          : `btw · ${parentLabel()}`}
                    </span>
                  </div>
                }
              />
            </div>
          </div>
        </div>
      </div>
      <Show when={outlineStyle()}>
        {(style) => <div class="modal-drag-outline" style={style()} />}
      </Show>
    </div>
  );
}
