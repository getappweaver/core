// ---------------------------------------------------------------------------
// web/src/components/WebCommandOutputModal.tsx — generic WebNode / text output
// ---------------------------------------------------------------------------

import type { JSX } from 'solid-js';
import { Show } from 'solid-js';

import type { WebAction, WebNodeRoot } from '@src/web/ui-schema';

import type {
  RunWebActionParams,
  WebEntityPendingState,
} from '../commands/types';

import { ModalHeaderActions } from './ModalHeaderActions';
import { useModalDrag } from './useModalDrag';
import { useModalMaximize } from './useModalMaximize';
import type { WebFileSuggestionInputHandler } from './web-node/contexts';
import { WebNodeShadowRoot } from './WebNodeShadowRoot';

type WebCommandOutputModalProps = {
  title: string;
  iconUrl?: string | null;
  ariaLabel: string;
  onClose: () => void;
  onFileSuggestionInput?: WebFileSuggestionInputHandler;
  loading: boolean;
  error: string | null;
  text: string | null;
  web: WebNodeRoot | null;
  currentUserPubkey: string | null;
  dockAvailable: boolean;
  onReplaceWeb: (root: WebNodeRoot) => void;
  isWebUiBusy: (sourceId: string) => boolean;
  getWebEntityPending: (
    sourceId: string,
    entityKey: string,
  ) => WebEntityPendingState;
  chromeWebCommandSourceId: string;
  onRunWebAction: (action: WebAction, params?: RunWebActionParams) => void;
  /** When set, a prompt from a chrome command is shown above the main body. */
  chromePromptOverlay?: () => JSX.Element | null;
};

export function WebCommandOutputModal(
  props: WebCommandOutputModalProps,
): JSX.Element {
  let modalEl: HTMLDivElement | undefined;
  let headerEl: HTMLDivElement | undefined;

  const { maximized, toggleMaximized, backdropStyle } = useModalMaximize();

  const {
    dragging,
    draggable,
    modalStyle,
    outlineStyle,
    shouldIgnoreBackdropClick,
    onHeaderPointerDown,
  } = useModalDrag({
    maximized,
    modalRef: () => modalEl,
    headerRef: () => headerEl,
  });

  function handleBackdropClick(e: MouseEvent): void {
    if (shouldIgnoreBackdropClick()) {
      return;
    }

    if (e.target === e.currentTarget) {
      props.onClose();
    }
  }

  function handleKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      props.onClose();
    }
  }

  return (
    <div
      class="modal-backdrop"
      classList={{ 'modal-backdrop--maximized': maximized() }}
      style={backdropStyle()}
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label={props.ariaLabel}
    >
      <div
        ref={(el) => {
          modalEl = el;
        }}
        class="modal panel status-modal-panel"
        classList={{ 'modal--maximized': maximized() }}
        style={modalStyle()}
      >
        <div
          ref={(el) => {
            headerEl = el;
          }}
          class="modal-header"
          classList={{
            'modal-header--draggable': draggable(),
            'modal-header--dragging': dragging(),
          }}
          onPointerDown={onHeaderPointerDown}
        >
          <span class="modal-title modal-title--with-icon">
            <Show when={props.iconUrl}>
              {(iconUrl) => (
                <img
                  src={iconUrl()}
                  alt=""
                  aria-hidden="true"
                  class="modal-title-icon"
                />
              )}
            </Show>
            <span>{props.title}</span>
          </span>
          <ModalHeaderActions
            maximized={maximized()}
            onToggleMaximize={toggleMaximized}
            onClose={props.onClose}
            closeAriaLabel="Close"
            closeGlyph="✕"
          />
        </div>

        <div class="modal-body status-modal-body">
          {props.chromePromptOverlay?.()}

          <Show when={props.loading}>
            <p class="status-modal-loading">Loading…</p>
          </Show>

          <Show when={!props.loading && props.error}>
            <p class="status-modal-error" role="alert">
              {props.error}
            </p>
          </Show>

          <Show when={!props.loading && !props.error && props.web}>
            {(getWeb) => (
              <div class="status-modal-web">
                <WebNodeShadowRoot
                  root={getWeb()}
                  renderSurface="modal"
                  dockAvailable={props.dockAvailable}
                  currentUserPubkey={props.currentUserPubkey}
                  busy={props.isWebUiBusy(props.chromeWebCommandSourceId)}
                  getEntityPending={(entityKey) =>
                    props.getWebEntityPending(
                      props.chromeWebCommandSourceId,
                      entityKey,
                    )
                  }
                  onRunAction={(action, params) =>
                    props.onRunWebAction(action, {
                      ...params,
                      onReplaceRoot: props.onReplaceWeb,
                    })
                  }
                  onReplaceRoot={props.onReplaceWeb}
                  onFileSuggestionInput={props.onFileSuggestionInput}
                />
              </div>
            )}
          </Show>

          <Show
            when={
              !props.loading &&
              !props.error &&
              !props.web &&
              props.text !== null &&
              props.text !== ''
            }
          >
            <pre class="status-modal-text">{props.text}</pre>
          </Show>

          <Show
            when={
              !props.loading &&
              !props.error &&
              !props.web &&
              (props.text === null || props.text === '')
            }
          >
            <p class="status-modal-empty muted">(no output)</p>
          </Show>
        </div>
      </div>
      <Show when={outlineStyle()}>
        {(style) => (
          <div class="modal-drag-outline" style={style()} aria-hidden="true" />
        )}
      </Show>
    </div>
  );
}
