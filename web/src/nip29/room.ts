import {
  getEventHash,
  verifyEvent,
  type EventTemplate,
  type NostrEvent,
} from 'nostr-tools';
import { Relay } from 'nostr-tools/relay';
import { createEffect, createSignal, onCleanup, onMount } from 'solid-js';

import { roomQuoteIds } from './quotes';

export type RoomAddress = { relay: string; groupId: string };
export type RoomSigner = {
  pubkey: string;
  sign: (event: EventTemplate, title: string) => Promise<NostrEvent | null>;
};

export const MESSAGE = 9;
export const REACTION = 7;
export const JOIN = 9021;
export const LEAVE = 9022;
export const METADATA = 39000;
export const ADMINS = 39001;
export const MEMBERS = 39002;

type RoomState = Partial<Record<number, NostrEvent>>;
type RoomAction = {
  signer: RoomSigner;
  kind: typeof MESSAGE | typeof REACTION | typeof JOIN | typeof LEAVE;
  content: string;
  target: NostrEvent | null;
};

export function eventTag(event: NostrEvent | undefined, name: string) {
  return event?.tags.find((tag) => tag[0] === name)?.[1];
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function relayPublicKey(relay: string, signal: AbortSignal) {
  const url = new URL(relay);
  url.protocol = 'https:';

  const response = await fetch(url, {
    headers: { Accept: 'application/nostr+json' },
    credentials: 'omit',
    redirect: 'error',
    signal,
  });

  if (!response.ok) {
    throw new Error(`Relay information returned HTTP ${response.status}.`);
  }

  // NIP-11's `pubkey` is the relay operator; `self` is the group event signer.
  const info = (await response.json()) as { self?: unknown };

  if (typeof info.self !== 'string' || !/^[a-f0-9]{64}$/.test(info.self)) {
    throw new Error('The relay did not advertise its signing key.');
  }

  return info.self;
}

async function signRoomEvent(input: {
  signer: RoomSigner;
  event: EventTemplate;
  title: string;
}) {
  const { signer, event, title } = input;
  const expectedId = getEventHash({ ...event, pubkey: signer.pubkey });
  const signed = await signer.sign(event, title);

  if (!signed) {
    throw new Error(
      'Signing was cancelled. Approve the request in your signer and try again.',
    );
  }

  if (
    signed.pubkey !== signer.pubkey ||
    signed.id !== expectedId ||
    getEventHash(signed) !== expectedId ||
    !verifyEvent(signed)
  ) {
    throw new Error(
      'The signer returned a different or invalid event. Check which account is active.',
    );
  }

  return signed;
}

export function createRoom({ relay: url, groupId }: RoomAddress) {
  const [connection, setConnection] = createSignal<
    'Connecting' | 'Connected' | 'Disconnected'
  >('Connecting');

  const [readError, setReadError] = createSignal('');
  const [metadataError, setMetadataError] = createSignal('');
  const [loaded, setLoaded] = createSignal(false);
  const [messages, setMessages] = createSignal<NostrEvent[]>([]);

  const [quotedMessages, setQuotedMessages] = createSignal(
    new Map<string, NostrEvent>(),
  );

  const [reactions, setReactions] = createSignal<NostrEvent[]>([]);
  const [state, setState] = createSignal<RoomState>({});
  let relay: Relay | null = null;
  let abort: AbortController | null = null;
  let authenticatedAs: string | null = null;
  const recent = new Map<string, NostrEvent>();
  const searchedQuotes = new Set<string>();

  function close() {
    const old = relay;
    relay = null;
    abort?.abort();
    old?.close();
  }

  async function connect() {
    close();
    searchedQuotes.clear();
    const current = new Relay(url, { enableReconnect: false });
    const request = new AbortController();
    relay = current;
    abort = request;
    authenticatedAs = null;
    setConnection('Connecting');
    setReadError('');
    setMetadataError('');
    setLoaded(false);
    current.publishTimeout = 8000;

    current.onclose = () => {
      if (relay === current) {
        setConnection('Disconnected');
      }
    };

    try {
      await current.connect({ timeout: 8000, abort: request.signal });

      if (relay !== current) {
        return;
      }

      setConnection('Connected');

      current.subscribe(
        [
          { kinds: [MESSAGE], '#h': [groupId], limit: 100 },
          { kinds: [REACTION], '#h': [groupId], limit: 300 },
        ],
        {
          onevent(event) {
            if (
              relay !== current ||
              eventTag(event, 'h') !== groupId ||
              !Number.isFinite(new Date(event.created_at * 1000).getTime()) ||
              recent.has(event.id)
            ) {
              return;
            }

            recent.set(event.id, event);

            if (recent.size > 50) {
              recent.delete(recent.keys().next().value!);
            }

            const update = event.kind === MESSAGE ? setMessages : setReactions;

            update((events) =>
              events.some((item) => item.id === event.id)
                ? events
                : [...events, event]
                    .sort(
                      (a, b) =>
                        a.created_at - b.created_at || a.id.localeCompare(b.id),
                    )
                    .slice(event.kind === MESSAGE ? -100 : -300),
            );
          },
          oneose: () => {
            if (relay === current) {
              setLoaded(true);
            }
          },
          onclose(reason) {
            if (relay === current) {
              setReadError(
                `Chat subscription closed: ${reason}. Reconnect to try again.`,
              );
            }
          },
        },
      );
    } catch (error) {
      if (relay === current) {
        close();
        setConnection('Disconnected');

        setReadError(
          `Could not connect: ${errorText(error)}. Check your connection and retry.`,
        );
      }

      return;
    }

    try {
      const pubkey = await relayPublicKey(
        url,
        AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      );

      if (relay !== current || !current.connected) {
        return;
      }

      current.subscribe(
        [
          {
            kinds: [METADATA, ADMINS, MEMBERS],
            authors: [pubkey],
            '#d': [groupId],
          },
        ],
        {
          onevent(event) {
            if (
              relay !== current ||
              event.pubkey !== pubkey ||
              eventTag(event, 'd') !== groupId
            ) {
              return;
            }

            setState((previous) => {
              const known = previous[event.kind];

              if (
                known &&
                (known.created_at > event.created_at ||
                  (known.created_at === event.created_at &&
                    known.id <= event.id))
              ) {
                return previous;
              }

              return { ...previous, [event.kind]: event };
            });
          },
          onclose(reason) {
            if (relay === current && current.connected) {
              setMetadataError(`Group details unavailable: ${reason}`);
            }
          },
        },
      );
    } catch (error) {
      if (relay === current) {
        setMetadataError(`Group details unavailable: ${errorText(error)}`);
      }
    }
  }

  createEffect(() => {
    if (!loaded() || connection() !== 'Connected') {
      return;
    }

    const current = relay;

    if (!current) {
      return;
    }

    const timeline = messages();
    const visible = new Set(timeline.map((message) => message.id));

    const ids = [...new Set(timeline.flatMap(roomQuoteIds))].filter(
      (id) =>
        !visible.has(id) &&
        !quotedMessages().has(id) &&
        !searchedQuotes.has(id),
    );

    if (!ids.length) {
      return;
    }

    const timer = setTimeout(() => {
      if (relay !== current || !current.connected) {
        return;
      }

      for (const id of ids) {
        searchedQuotes.add(id);
      }

      const wanted = new Set(ids);

      const subscription = current.subscribe(
        [{ kinds: [MESSAGE], '#h': [groupId], ids }],
        {
          onevent(event) {
            if (
              relay !== current ||
              event.kind !== MESSAGE ||
              eventTag(event, 'h') !== groupId ||
              !wanted.has(event.id)
            ) {
              return;
            }

            setQuotedMessages(
              (known) =>
                new Map([...known, [event.id, event] as const].slice(-400)),
            );
          },
          oneose: () => subscription.close(),
        },
      );
    }, 80);

    onCleanup(() => clearTimeout(timer));
  });

  async function publish({ signer, kind, content, target }: RoomAction) {
    if (kind === REACTION && (!target || target.pubkey === signer.pubkey)) {
      throw new Error('You can only react to another person’s message.');
    }

    const current = relay;

    const assertConnected = () => {
      if (relay !== current || !current?.connected) {
        throw new Error('Relay disconnected. Reconnect and try again.');
      }
    };

    if (!current) {
      throw new Error('Connect to the room and try again.');
    }

    assertConnected();

    // NIP-42 authentication belongs to the connection, not the room membership.
    if (authenticatedAs && authenticatedAs !== signer.pubkey) {
      throw new Error('Reconnect before posting with a different account.');
    }

    const tags = [['h', groupId]];

    if (target && kind === MESSAGE) {
      // NIP-C7: a kind-9 reply quotes its parent with a q tag.
      tags.push(
        ['q', target.id, current.url, target.pubkey],
        ['p', target.pubkey, current.url],
      );
    } else if (target && kind === REACTION) {
      tags.push(
        ['e', target.id, current.url, target.pubkey],
        ['p', target.pubkey, current.url],
        ['k', String(target.kind)],
      );
    }

    if (kind === MESSAGE || kind === REACTION) {
      const previous = [...recent.values()]
        .reverse()
        .filter((event) => event.pubkey !== signer.pubkey)
        .slice(0, 3);

      if (previous.length) {
        tags.push([
          'previous',
          ...previous.map((event) => event.id.slice(0, 8)),
        ]);
      }
    }

    const title =
      kind === JOIN
        ? 'Join Nostr room'
        : kind === LEAVE
          ? 'Leave Nostr room'
          : kind === REACTION
            ? 'React in Nostr room'
            : target
              ? 'Reply in Nostr room'
              : 'Post in Nostr room';

    const event = await signRoomEvent({
      signer,
      title,
      event: { kind, content, tags, created_at: Math.floor(Date.now() / 1000) },
    });

    assertConnected();

    async function send() {
      try {
        await current!.publish(event);
      } catch (error) {
        if (kind !== JOIN || !errorText(error).startsWith('duplicate:')) {
          throw error;
        }
      }
    }

    try {
      await send();
    } catch (error) {
      if (!errorText(error).startsWith('auth-required:')) {
        throw error;
      }

      assertConnected();

      await current.auth(async (authEvent) => {
        const signed = await signRoomEvent({
          signer,
          event: authEvent,
          title: 'Authenticate to Nostr room relay',
        });

        assertConnected();

        return signed;
      });

      assertConnected();
      authenticatedAs = signer.pubkey;
      await send();
    }
  }

  onMount(() => void connect());
  onCleanup(close);

  return {
    connection,
    readError,
    metadataError,
    loaded,
    messages,
    quotedMessages,
    reactions,
    state,
    connect,
    resetAuthentication: () => {
      if (authenticatedAs) {
        void connect();
      }
    },
    publish,
  };
}
