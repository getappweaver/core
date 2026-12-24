import { nip19, type NostrEvent } from 'nostr-tools';
import { createMemo, createSignal, For, Show } from 'solid-js';

import { NostrAuthorLabel, useNostrProfile } from '../nostr/NostrAuthor';

type RoomMembersProps = {
  relay: string;
  admins: NostrEvent | undefined;
  members: NostrEvent | undefined;
  recentlyActive: ReadonlySet<string>;
};

function rosterKeys(event: NostrEvent | undefined) {
  return (
    event?.tags.flatMap(([tag, pubkey]) =>
      tag === 'p' && /^[a-f0-9]{64}$/.test(pubkey) ? [pubkey] : [],
    ) ?? []
  );
}

function MemberRow(props: {
  pubkey: string;
  relay: string;
  search: string;
  admin: boolean;
  active: boolean;
}) {
  const profile = useNostrProfile(() => ({
    relay: props.relay,
    pubkey: props.pubkey,
  }));

  const npub = createMemo(() => nip19.npubEncode(props.pubkey));

  const matches = () =>
    [props.pubkey, npub(), profile()?.name].some((value) =>
      value?.toLowerCase().includes(props.search),
    );

  return (
    <Show when={matches()}>
      <li class="nip29-member">
        <NostrAuthorLabel
          pubkey={props.pubkey}
          profile={profile()}
          fallback={`${npub().slice(0, 15)}…`}
        />
        <Show when={props.admin}>
          <span class="nip29-admin">Admin</span>
        </Show>
        <Show when={props.active}>
          <span
            class="nip29-active"
            title="Posted in the last 10 minutes"
            role="img"
            aria-label="Recently active"
          />
        </Show>
      </li>
    </Show>
  );
}

export function RoomMembers(props: RoomMembersProps) {
  const [query, setQuery] = createSignal('');
  const admins = createMemo(() => new Set(rosterKeys(props.admins)));

  const roster = createMemo(() => [
    ...new Set([...admins(), ...rosterKeys(props.members)]),
  ]);

  const ordered = createMemo(() =>
    [...roster()].sort(
      (a, b) =>
        Number(props.recentlyActive.has(b)) -
        Number(props.recentlyActive.has(a)),
    ),
  );

  return (
    <aside class="nip29-members" aria-label="Room members">
      <h3>
        Members
        <Show when={props.members || roster().length}>
          {' '}
          · {roster().length}
        </Show>
      </h3>
      <Show
        when={roster().length || props.members}
        fallback={<p>Member list unavailable.</p>}
      >
        <div class="nip29-member-search field-block">
          <input
            type="text"
            aria-label="Search members"
            placeholder="Search members"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <ul class="nip29-member-list" aria-label="Members">
          <For each={ordered()}>
            {(pubkey) => (
              <MemberRow
                pubkey={pubkey}
                relay={props.relay}
                search={query().trim().toLowerCase()}
                admin={admins().has(pubkey)}
                active={props.recentlyActive.has(pubkey)}
              />
            )}
          </For>
        </ul>
        <p class="nip29-members-empty">
          {query().trim() ? 'No matching members.' : 'No members listed.'}
        </p>
      </Show>
    </aside>
  );
}
