import { For, onCleanup, onMount, Show } from 'solid-js';

import type { ResourceAddress } from '@src/capabilities/resource-view.v1';
import type { NotificationInbox as Inbox } from '@src/web/notification-types';
import type { WebAction } from '@src/web/ui-schema';

import { WebButton } from '../components/WebButton';

export function NotificationInbox(props: {
  inbox: Inbox;
  onClose: () => void;
  onDismiss: (id: string) => void;
  onOpenAddress: (address: ResourceAddress, title: string) => void;
  onRunAction: (action: WebAction) => void;
}) {
  let closeButton: HTMLButtonElement | undefined;

  onMount(() => {
    const previous = document.activeElement;
    closeButton?.focus();

    onCleanup(() => {
      if (
        document.activeElement === document.body &&
        previous instanceof HTMLElement
      ) {
        previous.focus();
      }
    });
  });

  return (
    <div class="modal-backdrop">
      <section
        class="modal notification-inbox"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notification-inbox-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            props.onClose();
          }
        }}
      >
        <header class="modal-header">
          <h2 class="modal-title" id="notification-inbox-title">
            Notifications
          </h2>
          <WebButton
            ref={(element) => {
              closeButton = element;
            }}
            type="button"
            class="close-btn"
            aria-label="Close"
            onClick={props.onClose}
          >
            ✕
          </WebButton>
        </header>
        <div class="modal-body">
          <For each={props.inbox.items} fallback={<p>No notifications.</p>}>
            {(item) => (
              <article class="notification-inbox-row">
                <div>
                  <strong>{item.title}</strong> <small>{item.source}</small>
                </div>
                <Show when={item.body}>
                  <div>{item.body}</div>
                </Show>
                <div class="notification-inbox-actions">
                  <Show when={item.action}>
                    {(action) => (
                      <WebButton
                        type="button"
                        class="web-button"
                        onClick={() => {
                          props.onClose();
                          props.onOpenAddress(action().address, item.title);
                        }}
                      >
                        {action().label}
                      </WebButton>
                    )}
                  </Show>
                  <For each={item.actions}>
                    {({ label, action }) => (
                      <WebButton
                        type="button"
                        class="web-button"
                        onClick={() => {
                          props.onClose();
                          props.onRunAction(action);
                        }}
                      >
                        {label}
                      </WebButton>
                    )}
                  </For>
                  <Show when={item.dismissible}>
                    <WebButton
                      type="button"
                      class="web-button"
                      onClick={() => {
                        closeButton?.focus();
                        props.onDismiss(item.id);
                      }}
                    >
                      Dismiss
                    </WebButton>
                  </Show>
                </div>
              </article>
            )}
          </For>
          <Show when={props.inbox.count > props.inbox.items.length}>
            <p>
              Showing the latest {props.inbox.items.length} of{' '}
              {props.inbox.count}.
            </p>
          </Show>
        </div>
      </section>
    </div>
  );
}
