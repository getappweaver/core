import { createSignal, onCleanup, Show } from 'solid-js';
import { Portal } from 'solid-js/web';

export function AndroidAppModal(props: {
  close: () => void;
  token: (url: string, method: string) => Promise<string | null>;
}) {
  const [qr, setQr] = createSignal('');
  const [status, setStatus] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const canPair =
    window.location.protocol === 'https:' ||
    ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

  let timeout: number | undefined;
  onCleanup(() => window.clearTimeout(timeout));

  async function request(method: 'POST' | 'DELETE') {
    if (!canPair) {
      return;
    }

    setBusy(true);
    setQr('');
    setStatus('');
    window.clearTimeout(timeout);

    try {
      const endpoint = new URL('/api/companion/pair', window.location.origin);
      endpoint.searchParams.set('nonce', window.crypto.randomUUID());
      const url = endpoint.href;
      const token = await props.token(url, method);

      if (!token) {
        throw new Error('Connect with the AppWeaver owner account first.');
      }

      const res = await fetch(url, {
        method,
        headers: { Authorization: `Nostr ${token}` },
        cache: 'no-store',
      });

      if (!res.ok) {
        throw new Error(
          res.status === 404
            ? 'The companion listener is unavailable. Make sure AppWeaver can reach the desktop FIPS daemon.'
            : res.status === 409
              ? 'A phone is already linked. Remove it before pairing another.'
              : 'The server did not authorize this request.',
        );
      }

      if (method === 'DELETE') {
        setStatus('Linked phone removed.');

        return;
      }

      const ticket = (await res.json()) as { expires: number };
      const { toDataURL } = await import('qrcode');

      setQr(
        await toDataURL(JSON.stringify(ticket), {
          width: 320,
          margin: 2,
          errorCorrectionLevel: 'M',
        }),
      );

      timeout = window.setTimeout(
        () => {
          setQr('');
          setStatus('Pairing code expired.');
        },
        Math.max(0, ticket.expires - Date.now()),
      );
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : 'Companion request failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Portal>
      <div class="modal-backdrop">
        <section
          class="modal"
          role="dialog"
          aria-modal="true"
          aria-label="Android App"
        >
          <header class="modal-header">
            <h2 class="modal-title">Android App</h2>
            <button
              type="button"
              class="close-btn"
              aria-label="Close"
              onClick={props.close}
            >
              ✕
            </button>
          </header>
          <div class="modal-body">
            <p>
              1. Install the AppWeaver Android Companion App. The signed APK is
              not yet published.
            </p>
            <a
              href="https://github.com/getappweaver/core/releases"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub Releases
            </a>
            <p>
              2. Generate a pairing QR and tap Connect to server in the
              installed app to scan it. The code expires in two minutes and can
              only be used once.
            </p>
            <Show when={!canPair}>
              <p role="status">
                Open this page over HTTPS or on localhost to safely generate a
                pairing code.
              </p>
            </Show>
            <button
              type="button"
              class="web-button"
              disabled={busy() || !canPair}
              onClick={() => void request('POST')}
            >
              Generate pairing QR
            </button>
            <button
              type="button"
              class="web-button"
              disabled={busy() || !canPair}
              onClick={() => {
                if (
                  window.confirm(
                    'Remove the linked Android phone and disconnect it?',
                  )
                ) {
                  void request('DELETE');
                }
              }}
            >
              Remove linked phone
            </button>
            <Show when={qr()}>
              {(src) => (
                <p>
                  <img
                    src={src()}
                    width="320"
                    style={{ 'max-width': '100%' }}
                    alt="One-time Android pairing QR"
                  />
                </p>
              )}
            </Show>
            <Show when={status()}>
              <p role="status">{status()}</p>
            </Show>
          </div>
        </section>
      </div>
    </Portal>
  );
}
