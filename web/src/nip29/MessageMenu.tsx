import { For, onCleanup, onMount, Show } from 'solid-js';

export const quickReactions = [
  { content: '+', label: '👍', name: 'Thumbs up' },
  { content: '❤️', label: '❤️', name: 'Heart' },
  { content: '🔥', label: '🔥', name: 'Fire' },
] as const;

type MessageMenuProps = {
  x: number;
  y: number;
  canReply: boolean;
  canReact: boolean;
  reacted: (emoji: string) => boolean;
  hasText: boolean;
  reply: () => void;
  react: (content: string) => void;
  copy: (format: 'text' | 'reference' | 'json') => void;
  close: (restoreFocus: boolean) => void;
};

export function MessageMenu(props: MessageMenuProps) {
  let panel!: HTMLDivElement;

  onMount(() => {
    panel.showPopover();
    const inset = 8;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    panel.style.left = `${Math.max(left + inset, Math.min(props.x, left + width - panel.offsetWidth - inset))}px`;
    panel.style.top = `${Math.max(top + inset, Math.min(props.y, top + height - panel.offsetHeight - inset))}px`;
    panel.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();

    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(panel)) {
        props.close(false);
      }
    };

    const resize = () => props.close(false);

    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        props.close(true);
      }
    };

    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', keydown, true);
    window.addEventListener('resize', resize);

    onCleanup(() => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', keydown, true);
      window.removeEventListener('resize', resize);
    });
  });

  return (
    <div
      ref={panel}
      popover="manual"
      class="nip29-message-menu"
      role="group"
      aria-label="Message actions"
      onFocusOut={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !panel.contains(event.relatedTarget)
        ) {
          props.close(false);
        }
      }}
    >
      <Show when={props.canReact}>
        <div
          class="nip29-quick-reactions"
          role="group"
          aria-label="Quick reactions"
        >
          <For each={quickReactions}>
            {(reaction) => (
              <button
                type="button"
                aria-label={`React: ${reaction.name}`}
                title={reaction.name}
                disabled={props.reacted(reaction.label)}
                onClick={() => props.react(reaction.content)}
              >
                {reaction.label}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.canReply}>
        <button type="button" onClick={props.reply}>
          Reply
        </button>
      </Show>
      <button
        type="button"
        disabled={!props.hasText}
        onClick={() => props.copy('text')}
      >
        Copy text
      </button>
      <button type="button" onClick={() => props.copy('reference')}>
        Copy Nostr reference
      </button>
      <button type="button" onClick={() => props.copy('json')}>
        Copy event JSON
      </button>
    </div>
  );
}
