import { SimplePool } from 'nostr-tools/pool';
import { createResource, createSignal, Show } from 'solid-js';

import { PROFILE_RELAYS_FOR_QUERY, uniqueRelays } from '@src/nostr/nip65';

import { ProfileMemoryCache } from './profileCache';

type Profile = { name: string | null; picture: string | null };
const emptyProfile: Profile = { name: null, picture: null };
const cache = new ProfileMemoryCache<Profile>();
type Batch = Map<string, (profile: Profile) => void>;
const batches = new Map<string, Batch>();

function parseProfile(content: string): Profile {
  try {
    const profile = JSON.parse(content);

    const name = [profile.display_name, profile.name].find(
      (value): value is string =>
        typeof value === 'string' && Boolean(value.trim()),
    );

    const url =
      typeof profile.picture === 'string' ? URL.parse(profile.picture) : null;

    return {
      name: name?.trim().slice(0, 80) ?? null,
      picture:
        url?.protocol === 'https:' && !url.username && !url.password
          ? url.href
          : null,
    };
  } catch {
    return emptyProfile;
  }
}

async function fetchBatch(relay: string, batch: Batch) {
  batches.delete(relay);
  const pool = new SimplePool({ enableReconnect: false });
  const profiles = new Map<string, Profile>();

  try {
    // These are public kind-0 lookups only. Do not send the room ID or messages.
    const events = await pool.querySync(
      uniqueRelays([relay, ...PROFILE_RELAYS_FOR_QUERY]),
      {
        kinds: [0],
        authors: [...batch.keys()],
      },
      { maxWait: 3500 },
    );

    for (const event of events.sort(
      (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
    )) {
      if (!profiles.has(event.pubkey)) {
        profiles.set(event.pubkey, parseProfile(event.content));
      }
    }
  } finally {
    pool.destroy();
    for (const [pubkey, resolve] of batch) {
      resolve(profiles.get(pubkey) ?? emptyProfile);
    }
  }
}

function loadProfile(relay: string, pubkey: string) {
  return cache.read({
    key: JSON.stringify([relay, pubkey]),
    freshTtlMs: 10 * 60_000,
    staleTtlMs: 60 * 60_000,
    forceRefresh: false,
    load: () =>
      new Promise<Profile>((resolve) => {
        let batch = batches.get(relay);

        if (!batch) {
          const pending: Batch = new Map();
          batches.set(relay, pending);

          setTimeout(
            () => void fetchBatch(relay, pending).catch(() => undefined),
            80,
          );

          batch = pending;
        }

        batch.set(pubkey, resolve);
      }),
  });
}

export function useNostrProfile(
  source: () => { relay: string; pubkey: string },
) {
  const [profile] = createResource(source, ({ relay, pubkey }) =>
    loadProfile(relay, pubkey),
  );

  return profile;
}

export function NostrAuthor(props: { pubkey: string; relay: string }) {
  const profile = useNostrProfile(() => ({
    relay: props.relay,
    pubkey: props.pubkey,
  }));

  return (
    <NostrAuthorLabel
      pubkey={props.pubkey}
      profile={profile()}
      fallback={null}
    />
  );
}

export function NostrAuthorLabel(props: {
  pubkey: string;
  profile: Profile | undefined;
  fallback: string | null;
}) {
  const [failedPicture, setFailedPicture] = createSignal('');

  const picture = () => {
    const url = props.profile?.picture;

    return url && url !== failedPicture() ? url : null;
  };

  return (
    <span class="nip29-author" title={props.pubkey}>
      <Show
        when={picture()}
        fallback={
          <span class="nip29-avatar" aria-hidden="true">
            {props.pubkey.slice(0, 2)}
          </span>
        }
      >
        {(url) => (
          <img
            class="nip29-avatar"
            src={url()}
            alt=""
            loading="lazy"
            referrerpolicy="no-referrer"
            onError={() => setFailedPicture(url())}
          />
        )}
      </Show>
      <span class="nip29-author-name" dir="auto">
        {props.profile?.name ??
          props.fallback ??
          `${props.pubkey.slice(0, 12)}…`}
      </span>
    </span>
  );
}
