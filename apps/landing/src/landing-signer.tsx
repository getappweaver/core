import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { ConnectModal } from '@web/src/components/ConnectModal';
import { UnlockModal } from '@web/src/components/UnlockModal';
import { useNostrAuth } from '@web/src/contexts/NostrAuthContext';

export function useLandingSigner() {
  const auth = useNostrAuth();
  const [dialog, setDialog] = createSignal<'connect' | 'unlock' | null>(null);
  let waiter: ((connected: boolean) => void) | null = null;

  function finish(connected: boolean) {
    setDialog(null);
    waiter?.(connected);
    waiter = null;
  }

  createEffect(() => {
    if (auth.authState().status === 'connected' && dialog()) finish(true);
  });
  onCleanup(() => finish(false));

  function connect(): Promise<boolean> {
    const state = auth.authState();
    if (state.status === 'connected') return Promise.resolve(true);
    finish(false);

    return new Promise((resolve) => {
      waiter = resolve;
      setDialog(state.status === 'locked' ? 'unlock' : 'connect');
    });
  }

  const signEvent: typeof auth.signEvent = async (event, options) =>
    (await connect()) ? auth.signEvent(event, options) : null;

  function Dialogs() {
    return (
      <>
        <Show when={dialog() === 'connect'}>
          <ConnectModal auth={auth} onClose={() => finish(false)} />
        </Show>
        <Show when={dialog() === 'unlock' && auth.authState().status === 'locked'}>
          <UnlockModal auth={auth} onClose={() => finish(false)} />
        </Show>
      </>
    );
  }

  return { auth, connect, signEvent, Dialogs };
}
