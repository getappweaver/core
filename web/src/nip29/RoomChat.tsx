import { nip19, type NostrEvent } from 'nostr-tools';
import {
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';

import { WebButton } from '../components/WebButton';
import { NostrAuthor } from '../nostr/NostrAuthor';

import { MessageMenu } from './MessageMenu';
import { roomMessageText, roomQuoteIds } from './quotes';
import {
  ADMINS,
  createRoom,
  errorText,
  eventTag,
  JOIN,
  LEAVE,
  MEMBERS,
  MESSAGE,
  METADATA,
  REACTION,
  type RoomAddress,
  type RoomSigner,
} from './room';
import { RoomMembers } from './RoomMembers';
import { RoomProfileMenu } from './RoomProfileMenu';
import './room.css';

type RoomChatProps = {
  room: RoomAddress;
  signer: RoomSigner | null;
  initialGuest: RoomSigner | null;
  initialSignedOut: boolean;
  enableGuest: (() => RoomSigner) | null;
  useAccount: (() => void | Promise<boolean>) | null;
  logout: { label: string; run: (guest: boolean) => void } | null;
};

const shortTime = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function CopyValue(props: { label: string; value: string }) {
  const [result, setResult] = createSignal('');

  return (
    <div class="nip29-actions nip29-reference">
      <code>{props.value}</code>
      <WebButton
        class="web-button"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(props.value);
            setResult('Copied');
          } catch {
            setResult('Select the text to copy it.');
          }
        }}
      >
        Copy {props.label}
      </WebButton>
      <span role="status">{result()}</span>
    </div>
  );
}

export function RoomChat(props: RoomChatProps) {
  const room = createRoom(props.room);
  const [guest, setGuest] = createSignal(props.initialGuest);
  const [signedOut, setSignedOut] = createSignal(props.initialSignedOut);
  const [busy, setBusy] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const [replyTo, setReplyTo] = createSignal<NostrEvent | null>(null);

  const [menu, setMenu] = createSignal<{
    message: NostrEvent;
    x: number;
    y: number;
    anchor: HTMLElement;
  } | null>(null);

  let composer: HTMLInputElement | undefined;
  let press:
    | {
        x: number;
        y: number;
        pointerId: number;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;

  function cancelPress() {
    clearTimeout(press?.timer);
    press = undefined;
  }

  onCleanup(cancelPress);

  function closeMenu(restoreFocus: boolean) {
    const anchor = menu()?.anchor;
    setMenu(null);

    if (restoreFocus) {
      anchor?.focus({ preventScroll: true });
    }
  }

  function openMenu(
    message: NostrEvent,
    trigger: { x: number; y: number; anchor: HTMLElement },
  ) {
    cancelPress();
    setMenu({ message, ...trigger });
  }

  function startPress(pointer: PointerEvent, message: NostrEvent) {
    cancelPress();

    if (
      !pointer.isPrimary ||
      pointer.pointerType !== 'touch' ||
      (pointer.target instanceof Element && pointer.target.closest('button, a'))
    ) {
      return;
    }

    const anchor = pointer.currentTarget as HTMLElement;
    const { clientX: x, clientY: y, pointerId } = pointer;

    press = {
      x,
      y,
      pointerId,
      timer: setTimeout(() => openMenu(message, { x, y, anchor }), 500),
    };
  }

  function trackPress(pointer: PointerEvent) {
    if (
      press?.pointerId === pointer.pointerId &&
      Math.hypot(pointer.clientX - press.x, pointer.clientY - press.y) > 10
    ) {
      cancelPress();
    }
  }

  const [notice, setNotice] = createSignal('');
  const [error, setError] = createSignal('');
  const [membership, setMembership] = createSignal<Record<string, boolean>>({});
  const signer = () => (signedOut() ? null : (guest() ?? props.signer));
  const metadata = () => room.state()[METADATA];

  const messagesById = createMemo(
    () => new Map(room.messages().map((event) => [event.id, event])),
  );

  let timeline: HTMLDivElement | undefined;
  let jumpHighlight: Animation | undefined;
  onCleanup(() => jumpHighlight?.cancel());

  function jumpToMessage(id: string) {
    const message = timeline?.querySelector<HTMLElement>(
      `[data-message-id="${id}"]`,
    );

    if (!message) {
      return;
    }

    message.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    message.focus({ preventScroll: true });
    jumpHighlight?.cancel();
    const tint = 'color-mix(in srgb, var(--color-accent) 22%, transparent)';

    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;

    jumpHighlight = message.animate(
      {
        backgroundColor: reducedMotion
          ? [tint, tint]
          : ['transparent', tint, 'transparent'],
      },
      reducedMotion
        ? 1500
        : { duration: 800, iterations: 3, easing: 'ease-in-out' },
    );
  }

  const reference = `${new URL(props.room.relay).host}'${props.room.groupId}`;
  const [now, setNow] = createSignal(Date.now());
  const today = () => new Date(now()).toDateString();

  const recentlyActive = createMemo(() => {
    const seconds = Math.floor(now() / 1000);

    return new Set(
      room
        .messages()
        .filter(
          ({ created_at }) =>
            created_at > seconds - 600 && created_at <= seconds,
        )
        .map(({ pubkey }) => pubkey),
    );
  });

  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);

    onCleanup(() => clearInterval(timer));
  });

  const address = createMemo(() => {
    const event = metadata();

    return (
      event &&
      nip19.naddrEncode({
        kind: METADATA,
        pubkey: event.pubkey,
        identifier: props.room.groupId,
        relays: [props.room.relay],
      })
    );
  });

  const rosterHas = (kind: number, pubkey: string) => {
    const roster = room.state()[kind];

    return (
      roster?.tags.some(([tag, value]) => tag === 'p' && value === pubkey) ??
      false
    );
  };

  const joined = () => {
    const pubkey = signer()?.pubkey;

    return pubkey
      ? (membership()[pubkey] ??
          (rosterHas(MEMBERS, pubkey) || rosterHas(ADMINS, pubkey)))
      : false;
  };

  const connected = () => room.connection() === 'Connected';
  const canAct = () => connected() && !busy();

  const reactionCounts = createMemo(() => {
    const counts = new Map<string, Map<string, Set<string>>>();

    for (const reaction of room.reactions()) {
      const target = reaction.tags.findLast(([tag]) => tag === 'e')?.[1];

      const label =
        reaction.content === '+' || reaction.content === ''
          ? '👍'
          : reaction.content === '-'
            ? '👎'
            : reaction.content;

      if (!target) {
        continue;
      }

      const labels = counts.get(target) ?? new Map<string, Set<string>>();
      const authors = labels.get(label) ?? new Set<string>();
      authors.add(reaction.pubkey);
      labels.set(label, authors);
      counts.set(target, labels);
    }

    return counts;
  });

  async function act(input: {
    kind: typeof JOIN | typeof LEAVE | typeof MESSAGE | typeof REACTION;
    content: string;
    target: NostrEvent | null;
  }) {
    const active = signer();

    if (
      !canAct() ||
      !active ||
      ((input.kind === MESSAGE || input.kind === REACTION) && !joined())
    ) {
      return;
    }

    setBusy(true);
    setError('');
    setNotice('');

    try {
      await room.publish({ signer: active, ...input });

      if (input.kind === JOIN || input.kind === LEAVE) {
        setMembership((previous) => ({
          ...previous,
          [active.pubkey]: input.kind === JOIN,
        }));

        setNotice(
          input.kind === JOIN
            ? 'Joined the room.'
            : 'Left the room. You can still read public messages.',
        );
      }

      if (input.kind === MESSAGE) {
        setDraft('');
        setReplyTo(null);
        setNotice('Message accepted by the relay.');
      }
    } catch (cause) {
      const action =
        input.kind === JOIN
          ? 'join'
          : input.kind === LEAVE
            ? 'leave'
            : input.kind === REACTION
              ? 'react'
              : 'post';

      const next =
        input.kind === JOIN
          ? 'If access is restricted, check with a room admin before retrying.'
          : 'Check your room access and connection before retrying.';

      setError(`Could not ${action}: ${errorText(cause)} ${next}`);
    } finally {
      setBusy(false);
    }
  }

  function joinGuest() {
    if (!canAct() || !props.enableGuest) {
      return;
    }

    try {
      setGuest(props.enableGuest());
      setSignedOut(false);
      void act({ kind: JOIN, content: '', target: null });
    } catch (cause) {
      setError(`Could not create a guest key: ${errorText(cause)}`);
    }
  }

  function clearIdentityView() {
    room.resetAuthentication();
    setDraft('');
    setReplyTo(null);
    setError('');
    setNotice('');
  }

  async function useAccount() {
    if ((await props.useAccount?.()) === false) {
      return;
    }

    setGuest(null);
    setSignedOut(false);
    clearIdentityView();
  }

  function logOut() {
    props.logout?.run(Boolean(guest()));
    setGuest(null);
    setSignedOut(true);
    clearIdentityView();
  }

  async function copyMessage(
    message: NostrEvent,
    format: 'text' | 'reference' | 'json',
  ) {
    const value =
      format === 'text'
        ? roomMessageText(message)
        : format === 'json'
          ? JSON.stringify(message, null, 2)
          : `nostr:${nip19.neventEncode({ id: message.id, author: message.pubkey, kind: MESSAGE, relays: [props.room.relay] })}`;

    closeMenu(true);
    setError('');
    setNotice('');

    try {
      await navigator.clipboard.writeText(value);
      setNotice('Copied to clipboard.');
    } catch {
      setError('Could not copy. Check clipboard permissions and try again.');
    }
  }

  return (
    <section class="nip29-room" aria-label="Nostr group chat">
      <header class="nip29-room-header">
        <Show when={signer() || props.useAccount || props.enableGuest}>
          <RoomProfileMenu connected={Boolean(signer())}>
            {(close) => (
              <>
                <Show when={signer()} fallback={<p>Signed out</p>}>
                  {(active) => (
                    <div class="nip29-profile-identity">
                      <NostrAuthor
                        pubkey={active().pubkey}
                        relay={props.room.relay}
                      />
                      <Show when={guest()}>
                        <small>Guest</small>
                      </Show>
                    </div>
                  )}
                </Show>
                <Show when={props.enableGuest && !signer()}>
                  <button
                    type="button"
                    disabled={!canAct()}
                    onClick={() => {
                      close();
                      joinGuest();
                    }}
                  >
                    Join as guest
                  </button>
                </Show>
                <Show when={props.useAccount && (!signer() || guest())}>
                  <button
                    type="button"
                    disabled={busy()}
                    onClick={() => {
                      close();
                      void useAccount();
                    }}
                  >
                    Use my Nostr account
                  </button>
                </Show>
                <Show when={signer()}>
                  <button
                    type="button"
                    disabled={!canAct()}
                    onClick={() => {
                      close();

                      void act({
                        kind: joined() ? LEAVE : JOIN,
                        content: '',
                        target: null,
                      });
                    }}
                  >
                    {joined() ? 'Leave room' : 'Join room'}
                  </button>
                  <Show when={props.logout}>
                    {(action) => (
                      <button
                        type="button"
                        disabled={busy()}
                        onClick={() => {
                          close();
                          logOut();
                        }}
                      >
                        {action().label}
                      </button>
                    )}
                  </Show>
                </Show>
              </>
            )}
          </RoomProfileMenu>
        </Show>
        <details class="nip29-room-details">
          <summary>
            #
            {eventTag(metadata(), 'name')?.replace(/^#/, '') ||
              props.room.groupId}
          </summary>
          <p>{eventTag(metadata(), 'about')}</p>
          <CopyValue label="room reference" value={reference} />
          <Show when={address()}>
            {(value) => <CopyValue label="naddr" value={value()} />}
          </Show>
          <Show when={room.metadataError()}>
            <p role="status">{room.metadataError()}</p>
          </Show>
        </details>
        <div class="nip29-actions">
          <span
            class="nip29-connection"
            role="status"
            aria-label="Relay connection"
          >
            {room.connection()}
          </span>
          <Show
            when={
              room.connection() === 'Disconnected' ||
              (connected() && room.readError())
            }
          >
            <WebButton
              class="web-button"
              type="button"
              disabled={busy()}
              onClick={() => void room.connect()}
            >
              {connected() ? 'Retry' : 'Connect'}
            </WebButton>
          </Show>
        </div>
        <Show when={room.readError()}>
          <p role="alert">{room.readError()}</p>
        </Show>
      </header>
      <div class="nip29-room-body">
        <div
          class="nip29-timeline"
          ref={timeline}
          role="log"
          aria-label="Room messages"
          tabindex="0"
        >
          <For
            each={room.messages()}
            fallback={
              <p>
                {room.loaded()
                  ? 'No messages yet.'
                  : connected() && !room.readError()
                    ? 'Loading messages…'
                    : 'Waiting for room messages.'}
              </p>
            }
          >
            {(event, index) => {
              const date = new Date(event.created_at * 1000);
              const day = date.toDateString();
              const quoteIds = roomQuoteIds(event);
              const text = roomMessageText(event, quoteIds);

              const startsDay = () => {
                const previous = room.messages()[index() - 1];

                return (
                  !previous ||
                  new Date(previous.created_at * 1000).toDateString() !== day
                );
              };

              return (
                <>
                  <Show when={startsDay()}>
                    <div class="nip29-day" role="separator" aria-label={day}>
                      <span>
                        {day === today() ? 'Today' : shortDate.format(date)}
                      </span>
                    </div>
                  </Show>
                  <article
                    class="nip29-message"
                    data-message-id={event.id}
                    tabindex="-1"
                    onContextMenu={(interaction) => {
                      interaction.preventDefault();

                      if (
                        menu()?.message.id === event.id &&
                        interaction instanceof PointerEvent &&
                        interaction.pointerType === 'touch'
                      ) {
                        return;
                      }

                      openMenu(event, {
                        x: interaction.clientX,
                        y: interaction.clientY,
                        anchor: interaction.currentTarget,
                      });
                    }}
                    onPointerDown={(pointer) => startPress(pointer, event)}
                    onPointerMove={trackPress}
                    onPointerUp={cancelPress}
                    onPointerCancel={cancelPress}
                    onPointerLeave={cancelPress}
                  >
                    <div class="nip29-actions nip29-message-header">
                      <NostrAuthor
                        pubkey={event.pubkey}
                        relay={props.room.relay}
                      />
                      <Show when={rosterHas(ADMINS, event.pubkey)}>
                        <span class="nip29-admin" title="Room administrator">
                          Admin
                        </span>
                      </Show>
                      <time
                        datetime={date.toISOString()}
                        title={date.toLocaleString()}
                      >
                        {shortTime.format(date)}
                      </time>
                      <button
                        type="button"
                        class="nip29-message-trigger"
                        aria-label="Message actions"
                        title="Message actions"
                        aria-expanded={menu()?.message.id === event.id}
                        onClick={(interaction) => {
                          const anchor = interaction.currentTarget;
                          const rect = anchor.getBoundingClientRect();

                          openMenu(event, {
                            x: rect.left,
                            y: rect.bottom,
                            anchor,
                          });
                        }}
                      >
                        ⋯
                      </button>
                    </div>
                    <For each={quoteIds}>
                      {(id) => {
                        const parent = () =>
                          messagesById().get(id) ??
                          room.quotedMessages().get(id);

                        const preview = () => {
                          const original = parent();

                          return (
                            <>
                              <span class="nip29-quote-label">Reply to</span>
                              <Show
                                when={original}
                                fallback={
                                  <span class="nip29-quote-text">
                                    Original message unavailable ·{' '}
                                    {id.slice(0, 8)}…
                                  </span>
                                }
                              >
                                {(message) => (
                                  <>
                                    <NostrAuthor
                                      pubkey={message().pubkey}
                                      relay={props.room.relay}
                                    />
                                    <span class="nip29-quote-text" dir="auto">
                                      {roomMessageText(message()).trim() ||
                                        'Message with no text'}
                                    </span>
                                  </>
                                )}
                              </Show>
                            </>
                          );
                        };

                        return (
                          <Show
                            when={messagesById().has(id)}
                            fallback={
                              <blockquote class="nip29-quote">
                                {preview()}
                              </blockquote>
                            }
                          >
                            <button
                              type="button"
                              class="nip29-quote nip29-quote-link"
                              title="Jump to original message"
                              onClick={() => jumpToMessage(id)}
                            >
                              {preview()}
                            </button>
                          </Show>
                        );
                      }}
                    </For>
                    <Show when={text.trim()}>
                      <p>{text}</p>
                    </Show>
                    <div class="nip29-actions">
                      <For each={[...(reactionCounts().get(event.id) ?? [])]}>
                        {([label, authors]) => (
                          <span>
                            {label} {authors.size}
                          </span>
                        )}
                      </For>
                    </div>
                  </article>
                </>
              );
            }}
          </For>
        </div>
        <RoomMembers
          relay={props.room.relay}
          admins={room.state()[ADMINS]}
          members={room.state()[MEMBERS]}
          recentlyActive={recentlyActive()}
        />
      </div>
      <Show when={menu()} keyed>
        {(active) => (
          <MessageMenu
            x={active.x}
            y={active.y}
            canReply={joined() && canAct()}
            canReact={
              joined() && canAct() && active.message.pubkey !== signer()?.pubkey
            }
            reacted={(emoji) =>
              reactionCounts()
                .get(active.message.id)
                ?.get(emoji)
                ?.has(signer()?.pubkey ?? '') ?? false
            }
            hasText={Boolean(roomMessageText(active.message).trim())}
            reply={() => {
              setReplyTo(active.message);
              closeMenu(false);
              composer?.focus();
            }}
            react={(content) => {
              closeMenu(true);
              void act({ kind: REACTION, content, target: active.message });
            }}
            copy={(format) => void copyMessage(active.message, format)}
            close={closeMenu}
          />
        )}
      </Show>
      <footer hidden={!joined() && !busy() && !notice() && !error()}>
        <Show when={joined()}>
          <Show when={replyTo()}>
            {(message) => (
              <div class="nip29-quote">
                <span>Replying to</span>
                <NostrAuthor
                  pubkey={message().pubkey}
                  relay={props.room.relay}
                />
                <button
                  type="button"
                  class="nip29-message-trigger"
                  disabled={busy()}
                  aria-label="Cancel reply"
                  onClick={() => {
                    setReplyTo(null);
                    composer?.focus();
                  }}
                >
                  ✕
                </button>
                <span class="nip29-quote-text" dir="auto">
                  {roomMessageText(message()).trim() || 'Message with no text'}
                </span>
              </div>
            )}
          </Show>
          <form
            class="nip29-actions field-block"
            onSubmit={(event) => {
              event.preventDefault();

              if (draft().trim()) {
                void act({
                  kind: MESSAGE,
                  content: draft().trim(),
                  target: replyTo(),
                });
              }
            }}
          >
            <input
              ref={composer}
              type="text"
              aria-label="Public message"
              placeholder="Write a public message…"
              maxLength={1500}
              value={draft()}
              onInput={(event) => setDraft(event.currentTarget.value)}
              disabled={busy()}
            />
            <WebButton
              class="web-button"
              type="submit"
              disabled={!canAct() || !draft().trim()}
            >
              Send
            </WebButton>
          </form>
        </Show>
        <Show when={busy() || notice()}>
          <p role="status">
            {busy() ? 'Waiting for signer or relay…' : notice()}
          </p>
        </Show>
        <Show when={error()}>
          <p role="alert">{error()}</p>
        </Show>
      </footer>
    </section>
  );
}
