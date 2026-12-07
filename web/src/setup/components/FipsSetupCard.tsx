import { createSignal, onCleanup, onMount, Show } from 'solid-js';

import type { SetupStatus } from '../transport';

const RELEASE = 'https://github.com/jmcorgan/fips/releases';
const DOCS = 'https://github.com/jmcorgan/fips/blob/master/packaging/README.md';
const APPWEAVER = 'https://getappweaver.com/';

const COMPANION_DOCS =
  'https://github.com/getappweaver/core/blob/main/apps/android/README.md#pair-and-connect-the-companion';

const guides: Record<string, { label: string; anchor: string; hint: string }> =
  {
    darwin: {
      label: 'macOS',
      anchor: '#macos-pkg',
      hint: 'Download the macOS .pkg for your Mac (arm64 for Apple Silicon or x86_64 for Intel). Open it in Installer and approve the installation if prompted. The package loads the FIPS background service.',
    },
    linux: {
      label: 'Linux',
      anchor: '',
      hint: 'Follow the upstream instructions for your distribution and service manager. If the fips service is already installed on a systemd host, you can start it with sudo systemctl start fips.',
    },
    win32: {
      label: 'Windows',
      anchor: '#windows-zip',
      hint: 'Use the upstream Windows ZIP and follow the Wintun and service setup instructions. Run the upstream service installer in an Administrator PowerShell window; Windows may ask for UAC approval.',
    },
  };

function agentPrompt(status: SetupStatus['fips']) {
  const host = status
    ? `${guides[status.platform]?.label ?? status.platform} (${status.architecture})`
    : 'unknown; help me identify it';

  return `Help me set up upstream FIPS for AppWeaver Android Companion on the machine running AppWeaver. Host reported by AppWeaver: ${host}. Usual package config path, if known: ${status?.standardConfig ?? 'unknown'}.

Start with the AppWeaver site (${APPWEAVER}) and its Android Companion guide (${COMPANION_DOCS}; apps/android/README.md in a local checkout). Use the latest stable upstream FIPS release (${RELEASE}) for new installs after checking compatibility, and use the upstream docs for the version actually installed (${DOCS}). Ask whether AppWeaver is native or in a container and whether I need home Wi-Fi only or cellular too. Start with read-only checks: find fipsctl, check the service, and identify its actual config path. Reuse a working installation and preserve its identity and linked phones.

If changes are needed, show me the exact commands and a config diff before applying anything. Back up the existing fips.yaml with its permissions intact. On a fresh install, if it is still the stock config, propose a complete replacement for me to review; otherwise make only the necessary edits. Preserve existing keys and file permissions. Avoid vi: on macOS or Linux, suggest sudoedit with a simple editor such as nano, or show me how to prepare the file unprivileged and review it before installing it. On Windows, explain the Administrator PowerShell equivalent. I will run privileged steps locally.

If you cannot inspect the file, tell me which sections you need and how to copy only a redacted excerpt (for example, using pbcopy on macOS). Do not ask for the entire file, admin passwords, private keys or nsecs, or other credentials. Keep secrets out of any diff or replacement shown in chat.

Check that the mesh identity persists and that the TUN and LAN UDP endpoint are available. For cellular, explain what FIPS Nostr rendezvous and direct UDP need on the host, and what TCP transit requires on both host and phone. Don't enable a public transit service or change peer access policies without asking. Then show how to start or reload only FIPS, verify with fipsctl show status and fipsctl show transports, and check AppWeaver's companion listener after I restart AppWeaver. Distinguish configuration checks from a real phone connection test.`;
}

export function FipsSetupCard(props: {
  status: SetupStatus['fips'];
  onRefresh: () => void;
}) {
  const [message, setMessage] = createSignal('');
  const guide = () => guides[props.status?.platform ?? ''];
  const prompt = () => agentPrompt(props.status);

  const ready = () => {
    const status = props.status;

    return Boolean(
      status?.meshAddress &&
      status.tunnel === 'active' &&
      status.persistent &&
      status.lanEndpoint &&
      !status.companionDisabled,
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
            <Show when={status().companionDisabled}>
              <p class="setup-copy">
                The AppWeaver companion listener is disabled by
                BOT_COMPANION_ENABLED=0.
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
        <a
          href={`${DOCS}${guide()?.anchor ?? ''}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Official installation guide
        </a>
        {' · '}
        <a href={APPWEAVER} target="_blank" rel="noopener noreferrer">
          AppWeaver website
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
        and connect over cellular to confirm remote access. See the{' '}
        <a
          href="https://github.com/jmcorgan/fips/blob/master/packaging/common/fips.yaml"
          target="_blank"
          rel="noopener noreferrer"
        >
          upstream configuration example
        </a>
        .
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
