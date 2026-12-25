import { supportRoom } from '@src/nostr/support-room';

import { useNostrAuth } from '../contexts/NostrAuthContext';
import { isWebDemoMode } from '../demo/runtime';

import type { RoomSigner } from './room';
import { RoomChat } from './RoomChat';

export function SupportChatModal(props: {
  close: () => void;
  connect: (() => void) | null;
}) {
  const auth = useNostrAuth();

  function account(): RoomSigner | null {
    const state = auth.authState();

    return !isWebDemoMode() && state.status === 'connected'
      ? {
          pubkey: state.pubkey,
          sign: (event, title) =>
            auth.signEvent(event, { title, allowedPubkeys: [state.pubkey] }),
        }
      : null;
  }

  return (
    <div
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Support Chat"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          props.close();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          props.close();
        }
      }}
    >
      <div class="modal panel support-chat-modal">
        <div class="modal-header">
          <span class="modal-title">Support Chat</span>
          <button
            type="button"
            class="close-btn"
            aria-label="Close"
            ref={(element) => queueMicrotask(() => element.focus())}
            onClick={props.close}
          >
            ✕
          </button>
        </div>
        <div class="modal-body">
          <RoomChat
            room={supportRoom}
            signer={account()}
            initialGuest={null}
            initialSignedOut={false}
            logout={{ label: 'Log out of AppWeaver', run: () => auth.logout() }}
            useAccount={props.connect}
            enableGuest={null}
          />
        </div>
      </div>
    </div>
  );
}
