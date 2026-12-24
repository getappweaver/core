import { onCleanup, onMount, type JSX } from 'solid-js';

export function RoomProfileMenu(props: {
  connected: boolean;
  children: (close: () => void) => JSX.Element;
}) {
  let details!: HTMLDetailsElement;
  let trigger!: HTMLElement;

  function close() {
    details.open = false;
    trigger.focus({ preventScroll: true });
  }

  onMount(() => {
    const outside = (event: PointerEvent) => {
      if (details.open && !event.composedPath().includes(details)) {
        details.open = false;
      }
    };

    document.addEventListener('pointerdown', outside);
    onCleanup(() => document.removeEventListener('pointerdown', outside));
  });

  return (
    <details
      class="nip29-profile"
      ref={details}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && details.open) {
          event.stopPropagation();
          close();
        }
      }}
      onFocusOut={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !details.contains(event.relatedTarget)
        ) {
          details.open = false;
        }
      }}
    >
      <summary ref={trigger} aria-label="Chat profile" title="Chat profile">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
        >
          <circle cx="12" cy="8" r="3.5" />
          <path d="M4.5 20v-1.5a7.5 7.5 0 0 1 15 0V20" />
        </svg>
        <span
          class="nip29-profile-indicator"
          classList={{ 'is-signed-in': props.connected }}
          aria-hidden="true"
        />
      </summary>
      <div
        class="nip29-profile-items"
        role="group"
        aria-label="Chat account and membership"
      >
        {props.children(close)}
      </div>
    </details>
  );
}
