import { Show } from 'solid-js';
import { render } from 'solid-js/web';
import { NostrAuthProvider } from '@web/src/contexts/NostrAuthContext';
import type { RoomAddress } from '@web/src/nip29/room';
import { supportChatPath } from '@web/src/nip29/support-room';

import { LandingRoom } from './landing-room';
import './styles.css';

function parseRoom(search: string): RoomAddress | null {
  const references = new URLSearchParams(search).getAll('nip29');
  if (references.length !== 1) return null;
  const [host, groupId, extra] = references[0].split("'");
  if (!/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(host) || !groupId || extra !== undefined || /\s|\p{Cc}/u.test(groupId)) return null;
  // NIP-19 TLV fields are at most 255 bytes long.
  if (new TextEncoder().encode(groupId).length > 255) return null;

  try {
    const relay = new URL(`wss://${host}`);

    return relay.href.length <= 255 ? { relay: relay.origin, groupId } : null;
  } catch {
    return null;
  }
}

const room = parseRoom(window.location.search);

render(() => (
  <main class="landing-chat">
    <a href="/">← AppWeaver</a>
    <h1>Support chat</h1>
    <Show when={room} fallback={<p>Invalid or missing room reference. <a href={supportChatPath}>Open AppWeaver Support →</a></p>}>
      {(selected) => (
        <NostrAuthProvider mode="landing">
          <LandingRoom room={selected()} />
        </NostrAuthProvider>
      )}
    </Show>
  </main>
), document.getElementById('root')!);
