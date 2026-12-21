import {
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';

import type { AppWeaverSession } from '@src/session';

type ComposerContextMenuButtonProps = {
  backend: string;
  label: string;
  estimated: boolean;
  wsConnected: boolean;
  compacting: boolean;
  sessionDiffAvailable: boolean;
  currentSessionId: string | null;
  currentSessionTitle: string | null;
  recentSessions: AppWeaverSession[];
  onCompact: () => void;
  onOpenBtw: () => void;
  onCreateNewSession: () => void;
  onShowSessionDiff: () => void;
  onRenameSession: (title: string) => void;
  removingSession: boolean;
  onRemoveSession: (sessionId: string) => void;
  onSelectSession: (sessionId: string) => void;
};

export function ComposerContextMenuButton(
  props: ComposerContextMenuButtonProps,
) {
  const [open, setOpen] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [draftTitle, setDraftTitle] = createSignal('');
  let root: HTMLDivElement | undefined;

  onMount(() => {
    function onDocPointerDown(event: PointerEvent): void {
      if (!open()) {
        return;
      }

      const t = event.target;

      if (root && t instanceof Node && !root.contains(t)) {
        setOpen(false);
      }
    }

    function onDocKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && open()) {
        setOpen(false);
      }
    }

    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);

    onCleanup(() => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
    });
  });

  const showCompact = () => props.backend === 'opencode';

  const buttonLabel = () =>
    props.compacting ? `Compacting… ${props.label}` : props.label;

  const sessionTree = createMemo(() => {
    const current = props.currentSessionId;
    const raw = props.recentSessions ?? [];

    const sessions: AppWeaverSession[] =
      current && !raw.some((session) => session.id === current)
        ? [
            {
              id: current,
              title: props.currentSessionTitle,
              updatedAt: 0,
              parentSessionId: null,
            },
            ...raw,
          ]
        : raw;

    const byId = new Map(sessions.map((session) => [session.id, session]));
    const childrenByParent = new Map<string, AppWeaverSession[]>();
    const roots: AppWeaverSession[] = [];

    for (const session of sessions) {
      const parentId =
        session.parentSessionId &&
        session.parentSessionId !== session.id &&
        byId.has(session.parentSessionId)
          ? session.parentSessionId
          : null;

      if (parentId === null) {
        roots.push(session);
      } else {
        const list = childrenByParent.get(parentId) ?? [];
        list.push(session);
        childrenByParent.set(parentId, list);
      }
    }

    const result: Array<{ session: AppWeaverSession; depth: number }> = [];
    const visited = new Set<string>();

    const walk = (session: AppWeaverSession, depth: number): void => {
      if (visited.has(session.id)) {
        return;
      }

      visited.add(session.id);
      result.push({ session, depth });

      for (const child of childrenByParent.get(session.id) ?? []) {
        walk(child, depth + 1);
      }
    };

    for (const root of roots) {
      walk(root, 0);
    }

    return result;
  });

  const displayTitle = (session: AppWeaverSession, depth: number) => {
    const title =
      (session.id === props.currentSessionId
        ? props.currentSessionTitle
        : null) ||
      session.title ||
      `Session ${session.id.slice(0, 8)}`;

    const maxChars = Math.max(16, 30 - Math.min(depth, 5) * 2);
    const characters = Array.from(title);

    return characters.length > maxChars
      ? `${characters.slice(0, maxChars - 1).join('')}…`
      : title;
  };

  return (
    <div
      class="composer-meta-dropdown composer-meta-dropdown--context"
      ref={root}
    >
      <button
        type="button"
        class="composer-meta-text composer-meta-text--muted composer-meta-text--context"
        classList={{ 'is-compacting': props.compacting }}
        disabled={!props.wsConnected}
        aria-expanded={open()}
        aria-haspopup="menu"
        title={
          props.wsConnected
            ? props.estimated
              ? 'Estimated from session text; token usage was not reported. Click for session context actions.'
              : 'Session context actions'
            : 'Connect WebSocket first'
        }
        onClick={() => setOpen((v) => !v)}
      >
        {buttonLabel()}
      </button>
      <Show when={open()}>
        <div class="web-overflow-panel is-flip-up" role="menu">
          <div class="composer-session-menu-heading">Sessions</div>
          <For each={sessionTree()}>
            {({ session, depth }) => (
              <>
                <button
                  type="button"
                  role="menuitem"
                  class="web-button composer-session-menu-item"
                  classList={{ 'composer-session-menu-item--child': depth > 0 }}
                  style={
                    depth > 0
                      ? {
                          'padding-left': `${0.5 + Math.min(depth, 5) * 0.85}rem`,
                        }
                      : undefined
                  }
                  title={session.title ?? undefined}
                  aria-current={
                    session.id === props.currentSessionId ? 'true' : undefined
                  }
                  onClick={() => {
                    setOpen(false);
                    props.onSelectSession(session.id);
                  }}
                >
                  {depth > 0 ? '└ ' : ''}
                  {session.id === props.currentSessionId ? '✓ ' : ''}
                  {displayTitle(session, depth)}
                </button>
                <Show when={session.id === props.currentSessionId}>
                  <button
                    type="button"
                    role="menuitem"
                    class="web-button composer-session-menu-item composer-session-menu-item--child composer-session-menu-item--fork"
                    style={{
                      'padding-left': `${0.5 + Math.min(depth + 1, 5) * 0.85}rem`,
                    }}
                    onClick={() => {
                      setRenaming(false);
                      setOpen(false);
                      props.onOpenBtw();
                    }}
                  >
                    └ + Fork (btw)…
                  </button>
                </Show>
              </>
            )}
          </For>
          <Show when={renaming()}>
            <form
              class="composer-session-rename"
              onSubmit={(event) => {
                event.preventDefault();
                const title = draftTitle().trim();

                if (!title) {
                  return;
                }

                setRenaming(false);
                setOpen(false);
                props.onRenameSession(title);
              }}
            >
              <input
                aria-label="Session title"
                value={draftTitle()}
                maxLength={120}
                onInput={(event) => setDraftTitle(event.currentTarget.value)}
              />
              <button type="submit" class="web-button">
                Save
              </button>
            </form>
          </Show>
          <button
            type="button"
            role="menuitem"
            class="web-button"
            disabled={!props.currentSessionId}
            onClick={() => {
              setDraftTitle(props.currentSessionTitle ?? '');
              setRenaming((value) => !value);
            }}
          >
            Rename session
          </button>
          <button
            type="button"
            role="menuitem"
            class="web-button tone-danger"
            disabled={!props.currentSessionId || props.removingSession}
            onClick={() => {
              const sessionId = props.currentSessionId;

              if (!sessionId) {
                return;
              }

              setRenaming(false);
              setOpen(false);
              props.onRemoveSession(sessionId);
            }}
          >
            Remove from recent sessions
          </button>
          <Show when={showCompact()}>
            <button
              type="button"
              role="menuitem"
              class="web-button"
              disabled={props.compacting}
              onClick={() => {
                if (props.compacting) {
                  return;
                }

                setOpen(false);
                props.onCompact();
              }}
            >
              {props.compacting ? 'Compacting…' : 'Compact'}
            </button>
          </Show>
          <button
            type="button"
            role="menuitem"
            class="web-button"
            disabled={!props.sessionDiffAvailable}
            onClick={() => {
              setOpen(false);
              props.onShowSessionDiff();
            }}
          >
            Show session changes
          </button>
          <button
            type="button"
            role="menuitem"
            class="web-button"
            onClick={() => {
              setOpen(false);
              props.onCreateNewSession();
            }}
          >
            Create new session
          </button>
        </div>
      </Show>
    </div>
  );
}
