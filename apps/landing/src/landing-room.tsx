import { RoomChat } from '@web/src/nip29/RoomChat';
import type { RoomAddress, RoomSigner } from '@web/src/nip29/room';

import { useLandingSigner } from './landing-signer';

const signerPreferenceKey = 'appweaver:landing:chat-signer';
type SignerPreference = 'account' | 'guest' | 'signed-out';

export function LandingRoom(props: { room: RoomAddress }) {
  const { auth, connect, signEvent, Dialogs } = useLandingSigner();

  function loadPreference() {
    try {
      return localStorage.getItem(signerPreferenceKey);
    } catch {
      return null;
    }
  }

  const preference = loadPreference();

  function rememberedGuest(): RoomSigner | null {
    if (preference === 'account' || preference === 'signed-out') return null;

    const pubkey = auth.restoreAnonymous();

    return pubkey ? { pubkey, sign: auth.signAnonymousEvent } : null;
  }

  function rememberSigner(method: SignerPreference) {
    try {
      localStorage.setItem(signerPreferenceKey, method);
    } catch {
      // A storage restriction should not interrupt an active signer session.
    }
  }

  function account(): RoomSigner | null {
    const state = auth.authState();

    return state.status === 'connected' ? {
      pubkey: state.pubkey,
      sign: (event, title) => signEvent(event, { title, allowedPubkeys: [state.pubkey] }),
    } : null;
  }

  return (
    <>
      <RoomChat room={props.room} signer={account()} initialGuest={rememberedGuest()} initialSignedOut={preference === 'signed-out'}
        logout={{ label: 'Log out', run: (guest) => {
          rememberSigner('signed-out');
          if (!guest) auth.logout();
        } }}
        useAccount={async () => {
          const connected = await connect();
          if (connected) rememberSigner('account');

          return connected;
        }}
        enableGuest={() => {
          const pubkey = auth.connectAnonymous();
          rememberSigner('guest');

          return { pubkey, sign: auth.signAnonymousEvent };
        }} />
      <Dialogs />
    </>
  );
}
