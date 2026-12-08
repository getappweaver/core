import { createSignal, onCleanup, onMount, Show } from 'solid-js';

import { saveSetupCompanionEnabled, type SetupStatus } from '../transport';

const RELEASE = 'https://github.com/jmcorgan/fips/releases';
const DOCS = 'https://learn.fips.network/lessons/13-try-it';

const APPWEAVER_DOCS =
  'https://getappweaver.com/docs/core/apps/android/readme/';

const guides: Record<string, { label: string; hint: string }> = {
  darwin: {
    label: 'macOS',
    hint: 'Download the macOS .pkg for your Mac (arm64 for Apple Silicon or x86_64 for Intel). Open it in Installer and approve the installation if prompted. The package loads the FIPS background service.',
  },
  linux: {
    label: 'Linux',
    hint: 'Follow the upstream instructions for your distribution and service manager. If the fips service is already installed on a systemd host, you can start it with sudo systemctl start fips.',
  },
  win32: {
    label: 'Windows',
    hint: 'Use the upstream Windows ZIP and follow the Wintun and service setup instructions. Run the upstream service installer in an Administrator PowerShell window; Windows may ask for UAC approval.',
  },
};

function agentPrompt(status: SetupStatus['fips']) {
  const host = status
    ? `${guides[status.platform]?.label ?? status.platform} (${status.architecture})`
    : 'unknown; help me identify it';

  const tool = status ? (status.tool ?? 'not detected') : 'unknown';

  const daemon = status
    ? status.meshAddress
      ? 'responded to fipsctl'
      : 'not confirmed reachable'
    : 'unknown';

  const configPath = status?.standardConfig
    ? `${status.standardConfig} (${status.configFileFound ? 'file found at standard path' : 'expected standard path'}; active path not verified)`
    : 'not detected';

  return `Help me set up upstream FIPS for AppWeaver Android Companion on the machine running AppWeaver.

AppWeaver host diagnostics:
- OS and architecture: ${host}
- fipsctl: ${tool}
- FIPS daemon: ${daemon}
- Config path: ${configPath}

Start with the Android Companion guide (${APPWEAVER_DOCS}; apps/android/README.md in a local checkout). For FIPS installation, start with Learn FIPS (${DOCS}) and check the instructions against the version and package actually installed. Use the latest compatible stable release (${RELEASE}) for new installs. Assume I want both home Wi-Fi and cellular access. Ask whether AppWeaver runs natively or in a container. Start with read-only checks: find fipsctl, check the service, and identify its actual config path. Reuse a working installation and preserve its identity and linked phones.

The YAML may require administrator access even to read. If access is denied, give me a local read-only command using sudo on macOS or Linux (for example, sudo less on the confirmed config path), or an elevated PowerShell equivalent on Windows. Ask me to inspect node.identity for an uncommented nsec field. For a new persistent identity, prefer node.identity.persistent: true with no inline nsec: FIPS automatically creates and reuses a separate fips.key next to the configuration. Preserve an existing identity, whether it uses fips.key or an inline nsec.

If you need to see the YAML, tell me which sections to share. Ask me to make a separate excerpt locally, replace any active nsec value with REDACTED, remove any other credentials, and review it before copying (for example, pbcopy < redacted-excerpt.yaml on macOS). Do not ask me to paste raw YAML, fips.key, the original nsec, or an admin password. Keep secrets out of any diff or replacement shown in chat.

Before any edit or replacement, show me the exact commands and a secret-free diff, and have me back up the existing fips.yaml locally with its permissions intact. Use sudo only where needed; I will run privileged steps locally. Prefer targeted edits to the original file using sudoedit with a simple editor such as nano on macOS or Linux, or the Windows equivalent. If a complete replacement is appropriate, stage it in a separate file for review. REDACTED is just a marker for the copy shared in chat. If the original uses an inline nsec, leave it untouched when editing in place, or restore the exact original key privately in the staged file before installing it. Do not regenerate or overwrite the existing fips.key.

Check that the mesh identity persists and that the TUN and LAN UDP endpoint are available. Android tries LAN UDP when eligible, then direct UDP via Nostr/STUN, then any enabled transit endpoints, UDP before TCP. Explain what needs to be in place on the host for those fallbacks. Don't change peer access policies or enable a public transit service without asking. Show how to start or reload only FIPS, verify with fipsctl show status and fipsctl show transports, and check the companion listener after I restart AppWeaver. Finally, have me turn off Wi-Fi on the phone, tap Connect, and check the connection history to see which path worked. A successful connection verifies that path, not every fallback.`;
}

export function FipsSetupCard(props: {
  token: string;
  status: SetupStatus['fips'];
  onRefresh: () => void;
}) {
  const [message, setMessage] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [savedEnabled, setSavedEnabled] = createSignal<boolean>();
  const [settingMessage, setSettingMessage] = createSignal('');
  const enabled = () => savedEnabled() ?? !props.status?.companionDisabled;
  const guide = () => guides[props.status?.platform ?? ''];
  const prompt = () => agentPrompt(props.status);

  const ready = () => {
    const status = props.status;

    return Boolean(
      status?.meshAddress &&
      status.tunnel === 'active' &&
      status.persistent &&
      status.lanEndpoint &&
      enabled(),
    );
  };

  let section!: HTMLElement;

  onMount(() => {
    if (window.location.hash !== '#setup-fips') {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      section.focus({ preventScroll: true });
      section.scrollIntoView({ block: 'start' });
    });

    onCleanup(() => window.cancelAnimationFrame(frame));
  });

  return (
    <section
      ref={section}
      id="setup-fips"
      tabIndex={-1}
      class="card setup-card setup-card--system"
      aria-labelledby="setup-fips-title"
    >
      <div class="setup-card-head">
        <h1 id="setup-fips-title">FIPS for Android Companion</h1>
        <span
          class="setup-badge"
          classList={{ 'is-ok': ready() }}
          title={
            ready()
              ? 'Local FIPS checks passed'
              : 'FIPS is optional for AppWeaver'
          }
        >
          {ready() ? 'ready' : 'optional'}
        </span>
      </div>
      <p class="setup-copy">
        Install FIPS on the machine running AppWeaver to connect your phone
        without a public URL, a separate tunnel service, or router port
        forwarding.
      </p>
      <Show
        when={props.status}
        fallback={<p class="setup-copy">Host diagnostics are unavailable.</p>}
      >
        {(status) => (
          <>
            <ul class="setup-copy">
              <li>
                Host: {guide()?.label ?? status().platform} (
                {status().architecture})
              </li>
              <li>
                FIPS service:{' '}
                {status().meshAddress
                  ? 'Reachable via fipsctl'
                  : status().tool
                    ? 'Not reachable via fipsctl'
                    : 'fipsctl not found'}
              </li>
              <li>
                Mesh address: {status().meshAddress ?? 'Not detected'} · Tunnel:{' '}
                {status().tunnel ?? 'Unknown'}
              </li>
              <li>
                Mesh identity:{' '}
                {status().persistent === null
                  ? 'Unknown'
                  : status().persistent
                    ? 'Persistent'
                    : 'Temporary'}
              </li>
              <li>
                Home Wi-Fi endpoint: {status().lanEndpoint ?? 'Not detected'}
              </li>
              <Show when={status().standardConfig}>
                {(path) => (
                  <li>
                    Config file (
                    {status().configFileFound
                      ? 'found at the standard path'
                      : 'usual path'}
                    ): <code>{path()}</code>. The service may use a custom path.
                  </li>
                )}
              </Show>
            </ul>
            <label class="setup-copy">
              <input
                type="checkbox"
                class="checkbox-retro"
                checked={enabled()}
                disabled={saving()}
                onChange={async (event) => {
                  const input = event.currentTarget;
                  const next = input.checked;
                  setSaving(true);
                  setSettingMessage('');
                  try {
                    await saveSetupCompanionEnabled(props.token, next);
                    setSavedEnabled(next);

                    setSettingMessage(
                      'Saved. Restart AppWeaver manually to apply.',
                    );
                  } catch {
                    input.checked = enabled();

                    setSettingMessage(
                      'Could not save the Android Companion setting.',
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
              />{' '}
              Enable Android Companion
            </label>
            <Show when={settingMessage()}>
              <p class="setup-copy" role="status">
                {settingMessage()}
              </p>
            </Show>
          </>
        )}
      </Show>
      <button type="button" class="web-button" onClick={props.onRefresh}>
        Recheck FIPS
      </button>
      <p class="setup-copy">
        {guide()?.hint ??
          'Choose the package and instructions for the host running AppWeaver.'}
      </p>
      <p class="setup-copy">
        <a href={RELEASE} target="_blank" rel="noopener noreferrer">
          FIPS downloads
        </a>
        {' · '}
        <a href={DOCS} target="_blank" rel="noopener noreferrer">
          FIPS installation guide
        </a>
        {' · '}
        <a href={APPWEAVER_DOCS} target="_blank" rel="noopener noreferrer">
          Android Companion guide
        </a>
      </p>
      <p class="setup-copy">
        Install or configure the service on the host. Enter any administrator
        password in the OS installer or your terminal. Once FIPS is running,
        restart AppWeaver to detect it, then return to{' '}
        <strong>Android App</strong> to pair. The status above describes the
        host; test the connection from your phone to confirm it works.
      </p>
      <p class="setup-copy">
        Already running FIPS? Keep your existing identity and configuration. For
        cellular access, check that Nostr rendezvous is configured on the host
        for direct UDP. If direct UDP fails, TCP fallback requires a compatible
        transit route on both the host and phone. Turn off Wi-Fi on the phone
        and connect over cellular to confirm remote access.
      </p>
      <details>
        <summary>Get help with installation and fips.yaml</summary>
        <p class="setup-copy">
          Copy this prompt into your preferred AI assistant for help with the
          host configuration.
        </p>
        <button
          type="button"
          class="web-button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(prompt());
              setMessage('Prompt copied.');
            } catch {
              setMessage(
                'Clipboard unavailable. Select and copy the prompt below.',
              );
            }
          }}
        >
          Copy setup prompt
        </button>
        <p role="status" class="setup-copy">
          {message()}
        </p>
        <pre class="setup-error-detail">{prompt()}</pre>
      </details>
    </section>
  );
}
