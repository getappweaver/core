import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';

import { AndroidReleaseDownload } from './AndroidReleaseDownload';

type LinkedPhone = {
  id: string;
  model: string | null;
  linkedAt: number | null;
  lastConnectedAt: number | null;
};

type TransitSettings = {
  enabled: boolean;
  hostname: string;
  udpPort: string;
  tcpPort: string;
  npub: string;
};

const TEST_HOST = 'test-us01.fips.network';

const formatTime = (time: number | null, missing: string) =>
  time === null ? missing : new Date(time).toLocaleString();

export function AndroidAppModal(props: {
  close: () => void;
  token: (url: string, method: string) => Promise<string | null>;
}) {
  const [qr, setQr] = createSignal('');
  const [status, setStatus] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [phones, setPhones] = createSignal<LinkedPhone[] | null>(null);
  const [selected, setSelected] = createSignal<string[]>([]);
  const [phoneStatus, setPhoneStatus] = createSignal('');
  const [managing, setManaging] = createSignal(false);
  const [transit, setTransit] = createSignal<TransitSettings | null>(null);
  const [transitDirty, setTransitDirty] = createSignal(false);
  const [transitStatus, setTransitStatus] = createSignal('');

  const canPair =
    window.location.protocol === 'https:' ||
    ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

  let timeout: number | undefined;
  const abort = new AbortController();

  onCleanup(() => {
    window.clearTimeout(timeout);
    abort.abort();
  });

  async function companionRequest({
    path,
    method,
    ids,
    settings,
  }: {
    path: 'pair' | 'devices' | 'transit';
    method: 'GET' | 'POST' | 'DELETE';
    ids: string[];
    settings: TransitSettings | null;
  }) {
    const endpoint = new URL(`/api/companion/${path}`, window.location.origin);
    endpoint.searchParams.set('nonce', window.crypto.randomUUID());

    if (settings) {
      endpoint.searchParams.set('enabled', settings.enabled ? '1' : '0');
      for (const field of ['hostname', 'udpPort', 'tcpPort', 'npub'] as const) {
        endpoint.searchParams.set(field, settings[field]);
      }
    }

    for (const id of ids) {
      endpoint.searchParams.append('device', id);
    }

    const token = await props.token(endpoint.href, method);

    if (!token) {
      throw new Error('Connect with the AppWeaver owner account first.');
    }

    const res = await fetch(endpoint, {
      method,
      headers: { Authorization: `Nostr ${token}` },
      cache: 'no-store',
      signal: abort.signal,
    });

    if (!res.ok) {
      if (res.status === 400 && path === 'transit') {
        const body = (await res.json()) as { error: string };
        throw new Error(body.error);
      }

      throw new Error(
        res.status === 404
          ? 'Companion controls unavailable. Check that AppWeaver is up to date and can reach the desktop FIPS daemon.'
          : res.status === 409
            ? 'Linked phone limit reached. Remove a phone to link another.'
            : 'The server did not authorize this request.',
      );
    }

    return res;
  }

  async function manage(method: 'GET' | 'DELETE') {
    if (!canPair || managing() || busy()) {
      return;
    }

    const ids = method === 'DELETE' ? selected() : [];
    setManaging(true);
    setPhoneStatus('');
    try {
      const res = await companionRequest({
        path: 'devices',
        method,
        ids,
        settings: null,
      });

      if (method === 'DELETE') {
        setPhones(
          (current) =>
            current?.filter((phone) => !ids.includes(phone.id)) ?? null,
        );

        setQr('');
        setStatus('');
        window.clearTimeout(timeout);

        setPhoneStatus(
          ids.length === 1 ? 'Linked phone removed.' : 'Linked phones removed.',
        );
      } else {
        const { devices, transit: saved } = (await res.json()) as {
          devices: LinkedPhone[];
          transit?: TransitSettings;
        };

        setPhones(devices);

        if (!transitDirty()) {
          setTransit(saved ?? null);
        }
      }

      setSelected([]);
    } catch (error) {
      setPhoneStatus(
        error instanceof Error
          ? error.message
          : 'Could not manage linked phones.',
      );
    } finally {
      setManaging(false);
    }
  }

  onMount(() => void manage('GET'));

  function editTransit(update: Partial<TransitSettings>) {
    const current = transit();

    if (!current) {
      return;
    }

    setTransit({ ...current, ...update });
    setTransitDirty(true);
    setTransitStatus('');
    setQr('');
    setStatus('');
    window.clearTimeout(timeout);
  }

  async function saveTransit() {
    const settings = transit();

    if (!canPair || !settings || !transitDirty() || managing() || busy()) {
      return;
    }

    setManaging(true);
    setTransitStatus('');
    try {
      const res = await companionRequest({
        path: 'transit',
        method: 'POST',
        ids: [],
        settings,
      });

      const { transit: saved } = (await res.json()) as {
        transit: TransitSettings;
      };

      setTransit(saved);
      setTransitDirty(false);

      setTransitStatus(
        'Saved. Scan a new pairing QR to update an already linked phone.',
      );
    } catch (error) {
      setTransitStatus(
        error instanceof Error
          ? error.message
          : 'Could not save transit settings.',
      );
    } finally {
      setManaging(false);
    }
  }

  async function generatePairingQr() {
    if (!canPair || transitDirty()) {
      return;
    }

    setBusy(true);
    setQr('');
    setStatus('');
    window.clearTimeout(timeout);

    try {
      const res = await companionRequest({
        path: 'pair',
        method: 'POST',
        ids: [],
        settings: null,
      });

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
          class="modal android-app-modal"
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
              <strong>1.</strong> <a href="/setup#setup-fips">Set up FIPS</a> on
              the AppWeaver host. If FIPS is already running, check its status
              in Setup.
            </p>
            <AndroidReleaseDownload />
            <p>
              <strong>3.</strong> Generate a pairing QR and tap Scan (New) in
              the installed app. The code expires in two minutes and can only be
              used once.
            </p>
            <Show when={!canPair}>
              <p role="status">
                Open this page over HTTPS or on localhost to safely generate a
                pairing code or manage linked phones.
              </p>
            </Show>
            <Show when={transit()}>
              {(settings) => (
                <section class="android-transit" aria-label="FIPS transit">
                  <label>
                    <input
                      type="checkbox"
                      class="checkbox-retro"
                      checked={settings().enabled}
                      disabled={busy() || managing()}
                      onChange={(event) =>
                        editTransit({ enabled: event.currentTarget.checked })
                      }
                    />{' '}
                    Use transit node
                  </label>
                  <Show when={settings().enabled}>
                    <div class="android-transit-fields">
                      <label class="field-block">
                        Host
                        <input
                          type="text"
                          value={settings().hostname}
                          disabled={busy() || managing()}
                          onInput={(event) =>
                            editTransit({
                              hostname: event.currentTarget.value,
                              npub: '',
                            })
                          }
                        />
                      </label>
                      <For each={['udpPort', 'tcpPort'] as const}>
                        {(field) => (
                          <label class="field-block">
                            {field === 'udpPort' ? 'UDP port' : 'TCP port'}
                            <input
                              type="text"
                              inputmode="numeric"
                              value={settings()[field]}
                              disabled={busy() || managing()}
                              onInput={(event) =>
                                editTransit({
                                  [field]: event.currentTarget.value,
                                })
                              }
                            />
                          </label>
                        )}
                      </For>
                    </div>
                    <Show
                      when={
                        settings().hostname.trim().toLowerCase() !== TEST_HOST
                      }
                    >
                      <label class="field-block">
                        FIPS public key (npub)
                        <input
                          type="text"
                          value={settings().npub}
                          disabled={busy() || managing()}
                          onInput={(event) =>
                            editTransit({ npub: event.currentTarget.value })
                          }
                        />
                      </label>
                    </Show>
                    <small>
                      Leave a port blank to skip that transport. UDP is tried
                      first.
                    </small>
                  </Show>
                  <Show when={transitDirty()}>
                    <button
                      type="button"
                      class="web-button"
                      disabled={busy() || managing()}
                      onClick={() => void saveTransit()}
                    >
                      Save transit settings
                    </button>
                  </Show>
                  <Show when={transitStatus()}>
                    <small role="status">{transitStatus()}</small>
                  </Show>
                </section>
              )}
            </Show>
            <button
              type="button"
              class="web-button"
              disabled={busy() || managing() || transitDirty() || !canPair}
              onClick={() => void generatePairingQr()}
            >
              Generate pairing QR
            </button>
            <Show when={qr()}>
              {(src) => (
                <p class="android-pairing-qr">
                  <img
                    src={src()}
                    width="320"
                    height="320"
                    alt="One-time Android pairing QR"
                    tabIndex={-1}
                    onLoad={(event) => {
                      event.currentTarget.focus({ preventScroll: true });
                      event.currentTarget.scrollIntoView({ block: 'center' });
                    }}
                  />
                </p>
              )}
            </Show>
            <Show when={status()}>
              <p role="status">{status()}</p>
            </Show>
            <Show when={canPair}>
              <section aria-label="Linked phones">
                <h3>Linked phones</h3>
                <Show when={phones()}>
                  {(list) => (
                    <Show
                      when={list().length}
                      fallback={<p>No phones linked.</p>}
                    >
                      <ul class="android-linked-phones">
                        <For each={list()}>
                          {(phone) => (
                            <li>
                              <label>
                                <input
                                  type="checkbox"
                                  class="checkbox-retro"
                                  checked={selected().includes(phone.id)}
                                  disabled={managing()}
                                  onChange={(event) => {
                                    const checked = event.currentTarget.checked;

                                    setSelected((ids) =>
                                      checked
                                        ? [...ids, phone.id]
                                        : ids.filter((id) => id !== phone.id),
                                    );
                                  }}
                                />{' '}
                                {phone.model ?? 'Android phone'} ·{' '}
                                {phone.id.slice(0, 8)}
                              </label>
                              <small>
                                Linked: {formatTime(phone.linkedAt, 'Unknown')}
                              </small>
                              <small>
                                Last connection:{' '}
                                {formatTime(
                                  phone.lastConnectedAt,
                                  'Not recorded',
                                )}
                              </small>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                  )}
                </Show>
                <button
                  type="button"
                  class="web-button"
                  disabled={busy() || managing()}
                  onClick={() => void manage('GET')}
                >
                  Refresh list
                </button>{' '}
                <button
                  type="button"
                  class="web-button"
                  disabled={busy() || managing() || !selected().length}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Remove and disconnect the selected Android phones?',
                      )
                    ) {
                      void manage('DELETE');
                    }
                  }}
                >
                  {selected().length > 1
                    ? 'Remove linked phones'
                    : 'Remove linked phone'}
                </button>
                <Show when={phoneStatus()}>
                  <p role="status">{phoneStatus()}</p>
                </Show>
              </section>
            </Show>
          </div>
        </section>
      </div>
    </Portal>
  );
}
