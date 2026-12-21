import type { JSX } from 'solid-js';
import { createEffect, createSignal, onMount, Show } from 'solid-js';

import { WebButton } from '../../components/WebButton';

type ComposerProps = {
  setInputRef?: (el: HTMLTextAreaElement) => void;
  inputId?: string;
  placeholder?: string;
  hideCommandLauncher?: boolean;
  value: string;
  fillHeight?: boolean;
  showSendButton?: boolean;
  enterKeyHint?: 'enter' | 'send';
  showAttachButton?: boolean;
  attaching?: boolean;
  onAttach?: () => void;
  onDropFiles?: (files: File[]) => void;
  onInput: JSX.EventHandler<HTMLTextAreaElement, InputEvent>;
  onPaste?: JSX.EventHandler<HTMLTextAreaElement, ClipboardEvent>;
  onDrop?: JSX.EventHandler<HTMLTextAreaElement, DragEvent>;
  onKeyDown: JSX.EventHandler<HTMLTextAreaElement, KeyboardEvent>;
  onOpenPalette: () => void;
  onSend?: () => void;
  footer?: JSX.Element;
};

function hasDragFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;

  if (!types) {
    return false;
  }

  return Array.from(types).includes('Files');
}

export function Composer(props: ComposerProps) {
  let textareaEl: HTMLTextAreaElement | undefined;
  const [dragOver, setDragOver] = createSignal(false);
  let dragDepth = 0;

  const resizeTextarea = () => {
    if (!textareaEl) {
      return;
    }

    if (props.fillHeight) {
      textareaEl.style.height = '';
      textareaEl.style.overflowY = 'auto';

      return;
    }

    textareaEl.style.height = 'auto';

    const computed = window.getComputedStyle(textareaEl);
    const lineHeight = Number.parseFloat(computed.lineHeight) || 20;
    const borderTop = Number.parseFloat(computed.borderTopWidth) || 0;
    const borderBottom = Number.parseFloat(computed.borderBottomWidth) || 0;
    const paddingTop = Number.parseFloat(computed.paddingTop) || 0;
    const paddingBottom = Number.parseFloat(computed.paddingBottom) || 0;

    const maxHeight =
      lineHeight * 4 + borderTop + borderBottom + paddingTop + paddingBottom;

    textareaEl.style.height = `${Math.min(textareaEl.scrollHeight, maxHeight)}px`;

    textareaEl.style.overflowY =
      textareaEl.scrollHeight > maxHeight ? 'auto' : 'hidden';
  };

  onMount(resizeTextarea);

  createEffect(() => {
    void props.value;
    void props.fillHeight;

    queueMicrotask(resizeTextarea);
  });

  const canSend = () => props.value.trim().length > 0;

  const hasActions = () =>
    props.showSendButton === true || props.showAttachButton === true;

  return (
    <div
      class="composer panel"
      classList={{
        'composer--with-send': props.showSendButton === true,
        'composer--with-attach': props.showAttachButton === true,
        'composer--no-launcher': props.hideCommandLauncher === true,
        'composer--drag-over': dragOver(),
      }}
      onDragEnter={(event) => {
        if (!props.onDropFiles || !hasDragFiles(event)) {
          return;
        }

        event.preventDefault();
        dragDepth += 1;
        setDragOver(true);
      }}
      onDragOver={(event) => {
        if (!props.onDropFiles || !hasDragFiles(event)) {
          return;
        }

        event.preventDefault();

        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDragLeave={(event) => {
        if (!props.onDropFiles || dragDepth === 0) {
          return;
        }

        event.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);

        if (dragDepth === 0) {
          setDragOver(false);
        }
      }}
      onDrop={(event) => {
        dragDepth = 0;
        setDragOver(false);

        if (!props.onDropFiles) {
          return;
        }

        const dropped = Array.from(event.dataTransfer?.files ?? []);

        if (dropped.length === 0) {
          return;
        }

        event.preventDefault();
        props.onDropFiles(dropped);
      }}
    >
      <Show when={!props.hideCommandLauncher}>
        <WebButton
          type="button"
          class="command-launcher"
          onClick={props.onOpenPalette}
        >
          /
        </WebButton>
      </Show>
      <div class="composer-input-wrap">
        <textarea
          id={props.inputId ?? 'composer-input'}
          name="message"
          rows={1}
          enterkeyhint={
            props.enterKeyHint ?? (props.showSendButton ? 'enter' : 'send')
          }
          ref={(el) => {
            textareaEl = el;
            props.setInputRef?.(el);
          }}
          value={props.value}
          onInput={props.onInput}
          onPaste={props.onPaste}
          onDrop={props.onDrop}
          onKeyDown={props.onKeyDown}
          placeholder={
            props.attaching
              ? 'Uploading files…'
              : (props.placeholder ?? 'Type a message or press / for commands')
          }
          aria-label="Message"
        />
        <Show when={hasActions()}>
          <div class="composer-input-actions">
            <Show when={props.showAttachButton}>
              <button
                type="button"
                class="composer-attach-button"
                classList={{
                  'composer-attach-button--busy': props.attaching === true,
                }}
                disabled={props.attaching === true}
                aria-label={
                  props.attaching ? 'Uploading files…' : 'Attach files'
                }
                title={props.attaching ? 'Uploading files…' : 'Attach files'}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => props.onAttach?.()}
              >
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="square"
                  stroke-linejoin="miter"
                  aria-hidden="true"
                  class="composer-attach-button__icon"
                >
                  <path d="M11.5 4.5L5.7 10.3a1.6 1.6 0 0 0 2.3 2.3l6-6a3 3 0 0 0-4.2-4.2l-6.2 6.2a4.4 4.4 0 0 0 6.2 6.2l5.2-5.2" />
                </svg>
              </button>
            </Show>
            <Show when={props.showSendButton}>
              <button
                type="button"
                class="composer-send-button"
                disabled={!canSend()}
                aria-label="Send message"
                title="Send message"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => props.onSend?.()}
              >
                <svg
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  aria-hidden="true"
                  class="composer-send-button__icon"
                >
                  <path d="M2 2l12 6-12 6 2.5-6L2 2zm3.4 5.2L4.6 9h4.6l-3.8-1.8z" />
                </svg>
              </button>
            </Show>
          </div>
        </Show>
      </div>
      {props.footer && <div class="composer-footer">{props.footer}</div>}
    </div>
  );
}
