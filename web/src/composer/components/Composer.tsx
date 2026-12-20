import type { JSX } from 'solid-js';
import { createEffect, onMount, Show } from 'solid-js';

import { WebButton } from '../../components/WebButton';

type ComposerProps = {
  setInputRef?: (el: HTMLTextAreaElement) => void;
  inputId?: string;
  placeholder?: string;
  hideCommandLauncher?: boolean;
  value: string;
  fillHeight?: boolean;
  showSendButton?: boolean;
  onInput: JSX.EventHandler<HTMLTextAreaElement, InputEvent>;
  onPaste?: JSX.EventHandler<HTMLTextAreaElement, ClipboardEvent>;
  onDrop?: JSX.EventHandler<HTMLTextAreaElement, DragEvent>;
  onKeyDown: JSX.EventHandler<HTMLTextAreaElement, KeyboardEvent>;
  onOpenPalette: () => void;
  onSend?: () => void;
  footer?: JSX.Element;
};

export function Composer(props: ComposerProps) {
  let textareaEl: HTMLTextAreaElement | undefined;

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

  return (
    <div
      class="composer panel"
      classList={{
        'composer--with-send': props.showSendButton === true,
        'composer--no-launcher': props.hideCommandLauncher === true,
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
          enterkeyhint={props.showSendButton ? 'enter' : 'send'}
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
            props.placeholder ?? 'Type a message or press / for commands'
          }
          aria-label="Message"
        />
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
      {props.footer && <div class="composer-footer">{props.footer}</div>}
    </div>
  );
}
