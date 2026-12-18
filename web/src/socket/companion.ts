import { createSignal } from 'solid-js';

export type CommandSocket = Pick<
  WebSocket,
  'readyState' | 'addEventListener' | 'send' | 'close'
>;

const [companionReady, setCompanionReady] = createSignal(false);
export { companionReady };

const [companionFragmentBridge, setCompanionFragmentBridge] =
  createSignal(false);

export { companionFragmentBridge };
const [companionIconRevision, setCompanionIconRevision] = createSignal('');
export { companionIconRevision };
export const isAndroidCompanion = Boolean(
  import.meta.env.VITE_APPWEAVER_ANDROID_COMPANION &&
  typeof window !== 'undefined' &&
  /^https:\/\/(?:[a-f0-9]{32}\.)?appweaver\.invalid$/.test(
    window.location.origin,
  ),
);

const [connection, setConnection] = createSignal({
  status: 'Disconnected',
  busy: false,
  history: [] as string[],
  canClearHistory: false,
});

const [connectionControlsReady, setConnectionControlsReady] =
  createSignal(false);

const [connectionCopied, setConnectionCopied] = createSignal(false);
export { connection, connectionControlsReady, connectionCopied };
let port: MessagePort | null = null;
let backHandler: (() => void) | null = null;
let nextId = 0;
let uiRendered = false;

const [companionUiUpdate, setCompanionUiUpdate] = createSignal({
  state: 'idle',
  message: '',
});

export { companionUiUpdate };

const [companionHostInstallHint, setCompanionHostInstallHint] =
  createSignal(false);

export { companionHostInstallHint };

export function companionHostInstallAction(action: 'open' | 'dismiss'): void {
  port?.postMessage(JSON.stringify({ type: `host_install_${action}` }));
}

type CompanionHostUi = {
  connected: boolean;
  busy: boolean;
  message: string;
  status: {
    hostVersion: string;
    sourceVersion: string | null;
    servedVersion: string | null;
    needsBuild: boolean;
    needsRestart: boolean;
    canBuild: boolean;
    canRestart: boolean;
    building: boolean;
  } | null;
};

const [companionHostUi, setCompanionHostUi] =
  createSignal<CompanionHostUi | null>(null);

export { companionHostUi };

export function companionHostUiAction(
  action: 'status' | 'build' | 'restart',
): void {
  port?.postMessage(JSON.stringify({ type: `host_ui_${action}` }));
}

const [companionApkOffer, setCompanionApkOffer] = createSignal('');
export { companionApkOffer };

const [companionApkInstall, setCompanionApkInstall] = createSignal({
  busy: false,
  message: '',
});

export { companionApkInstall };

export function companionApkAction(action: 'check' | 'download'): void {
  port?.postMessage(JSON.stringify({ type: `apk_${action}` }));
}

export function markCompanionUiRendered() {
  uiRendered = true;
  port?.postMessage(JSON.stringify({ type: 'ui_ready' }));
  syncBackHandler();
}

function syncBackHandler(): void {
  if (uiRendered) {
    port?.postMessage(
      JSON.stringify({ type: 'back_handler', enabled: backHandler !== null }),
    );
  }
}

export function onCompanionBack(handler: () => void): () => void {
  backHandler = handler;
  syncBackHandler();

  return () => {
    if (backHandler === handler) {
      backHandler = null;
      syncBackHandler();
    }
  };
}

if (isAndroidCompanion) {
  window.addEventListener('message', (event) => {
    if (
      port ||
      event.data !== 'appweaver-companion-v1' ||
      event.ports.length !== 1
    ) {
      return;
    }

    port = event.ports[0];

    port.addEventListener('message', (incoming: MessageEvent<string>) => {
      const { type, data } = JSON.parse(incoming.data) as {
        type: string;
        data: string;
      };

      if (type === 'ready') {
        setCompanionReady(data === 'true');
      }

      if (type === 'back') {
        backHandler?.();
      }

      if (type === 'fragment_bridge') {
        setCompanionFragmentBridge(data === '1');
      }

      if (type === 'icon_revision') {
        setCompanionIconRevision(/^[a-f0-9]{64}$/.test(data) ? data : '');
      }

      if (type === 'connection') {
        setConnection(JSON.parse(data) as ReturnType<typeof connection>);
      }

      if (type === 'connection_copied') {
        setConnectionCopied(true);
      }

      if (type === 'ui_update') {
        setCompanionUiUpdate(
          JSON.parse(data) as ReturnType<typeof companionUiUpdate>,
        );
      }

      if (type === 'host_ui') {
        setCompanionHostUi(JSON.parse(data) as CompanionHostUi);
      }

      if (type === 'host_install_hint') {
        setCompanionHostInstallHint(data === 'true');
      }

      if (type === 'apk_offer') {
        setCompanionApkOffer(
          /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(data) ? data : '',
        );
      }

      if (type === 'apk_install_state') {
        setCompanionApkInstall(
          JSON.parse(data) as ReturnType<typeof companionApkInstall>,
        );
      }
    });

    port.start();
    setConnectionControlsReady(true);

    if (uiRendered) {
      port.postMessage(JSON.stringify({ type: 'ui_ready' }));
      syncBackHandler();
    }

    port.postMessage(JSON.stringify({ type: 'connection_state' }));
  });
}

export function companionConnectionAction(
  action: 'connect' | 'scan' | 'copy' | 'update' | 'clear',
): void {
  setConnectionCopied(false);
  port?.postMessage(JSON.stringify({ type: `connection_${action}` }));
}

export function openCompanionSocket(): CommandSocket | null {
  const channel = port;

  if (!channel) {
    return null;
  }

  const id = ++nextId;
  const events = new EventTarget();
  let state: WebSocket['readyState'] = WebSocket.CONNECTING;

  const finish = () => {
    if (state === WebSocket.CLOSED) {
      return;
    }

    state = WebSocket.CLOSED;
    channel.removeEventListener('message', receive);
    events.dispatchEvent(new Event('close'));
  };

  function receive(event: MessageEvent<string>) {
    const message = JSON.parse(event.data) as {
      id: number;
      type: string;
      data: string;
    };

    if (message.id !== id) {
      return;
    }

    if (message.type === 'open') {
      state = WebSocket.OPEN;
      events.dispatchEvent(new Event('open'));
    } else if (message.type === 'message') {
      events.dispatchEvent(new MessageEvent('message', { data: message.data }));
    } else if (message.type === 'close') {
      finish();
    }
  }

  channel.addEventListener('message', receive);
  channel.postMessage(JSON.stringify({ type: 'open', id }));

  return {
    get readyState() {
      return state;
    },
    addEventListener: events.addEventListener.bind(
      events,
    ) as WebSocket['addEventListener'],
    send(data) {
      channel.postMessage(JSON.stringify({ type: 'send', id, data }));
    },
    close() {
      channel.postMessage(JSON.stringify({ type: 'close', id }));
      queueMicrotask(finish);
    },
  };
}

export async function readCompanionApi(
  path: '/api/health' | '/api/commands',
): Promise<Response> {
  return readNativeApi({ type: 'get', path }, null);
}

export async function readCompanionFragment(
  fragmentId: string,
  signal: AbortSignal,
): Promise<Response> {
  if (!companionFragmentBridge()) {
    throw new Error(
      'A newer Android Companion APK is required for widget fragments',
    );
  }

  return readNativeApi({ type: 'fragment_get', fragmentId }, signal);
}

type BridgeRead =
  | { type: 'get'; path: '/api/health' | '/api/commands' }
  | { type: 'fragment_get'; fragmentId: string };

async function readNativeApi(
  request: BridgeRead,
  signal: AbortSignal | null,
): Promise<Response> {
  const channel = port;

  signal?.throwIfAborted();

  if (!channel) {
    throw new Error('Android companion is not linked');
  }

  const id = ++nextId;

  return new Promise((resolve, reject) => {
    function cleanup() {
      window.clearTimeout(timeout);
      channel?.removeEventListener('message', receive);
      signal?.removeEventListener('abort', abort);
    }

    function cancelNative() {
      if (request.type === 'fragment_get') {
        channel?.postMessage(JSON.stringify({ type: 'fragment_cancel', id }));
      }
    }

    function abort() {
      cleanup();
      cancelNative();
      reject(signal?.reason);
    }

    function receive(event: MessageEvent<string>) {
      const message = JSON.parse(event.data) as {
        id: number;
        type: string;
        data: string;
      };

      if (message.id !== id || message.type !== 'response') {
        return;
      }

      cleanup();

      const result = JSON.parse(message.data) as {
        status?: number;
        body?: string;
        error?: string;
      };

      if (result.error || result.status == null) {
        reject(new Error(result.error ?? 'Invalid companion response'));
      } else {
        resolve(
          new Response(
            [204, 205, 304].includes(result.status) ? null : result.body,
            {
              status: result.status,
              headers: { 'Content-Type': 'application/json' },
            },
          ),
        );
      }
    }

    const timeout = window.setTimeout(() => {
      cleanup();
      cancelNative();
      reject(new Error('Companion request timed out'));
    }, 30_000);

    channel.addEventListener('message', receive);
    signal?.addEventListener('abort', abort, { once: true });
    channel.postMessage(JSON.stringify({ ...request, id }));
  });
}
