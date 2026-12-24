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

const [companionTransferBridge, setCompanionTransferBridge] =
  createSignal(false);

export { companionTransferBridge };
const [companionPiperBridge, setCompanionPiperBridge] = createSignal(false);
export { companionPiperBridge };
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
let pastedFilesHandler:
  | ((payload: { pickId: string; files: CompanionPickedFileInfo[] }) => void)
  | null = null;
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

export function onCompanionPastedFiles(
  handler: (payload: {
    pickId: string;
    files: CompanionPickedFileInfo[];
  }) => void,
): () => void {
  pastedFilesHandler = handler;

  return () => {
    if (pastedFilesHandler === handler) {
      pastedFilesHandler = null;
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

      if (type === 'transfer_bridge') {
        setCompanionTransferBridge(data === '1');
      }

      if (type === 'piper_bridge') {
        setCompanionPiperBridge(data === '1');
      }

      if (type === 'transfer_pasted') {
        const parsed = JSON.parse(data) as {
          pickId?: string;
          files?: CompanionPickedFileInfo[];
        };

        if (
          parsed.pickId &&
          Array.isArray(parsed.files) &&
          parsed.files.length > 0
        ) {
          if (pastedFilesHandler) {
            pastedFilesHandler({
              pickId: parsed.pickId,
              files: parsed.files,
            });
          } else {
            releaseCompanionPick(parsed.pickId);
          }
        }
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

// Match the native bridge's fragment worker limit.
const maxActiveFragmentReads = 2;
let activeFragmentReads = 0;
const pendingFragmentReads = new Set<() => Promise<void>>();

function drainFragmentReads(): void {
  for (const start of pendingFragmentReads) {
    if (activeFragmentReads >= maxActiveFragmentReads) {
      break;
    }

    pendingFragmentReads.delete(start);
    void start();
  }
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

  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    function abort() {
      pendingFragmentReads.delete(start);
      reject(signal.reason);
    }

    async function start() {
      activeFragmentReads++;

      try {
        resolve(
          await readNativeApi({ type: 'fragment_get', fragmentId }, signal),
        );
      } catch (error) {
        reject(error);
      } finally {
        signal.removeEventListener('abort', abort);
        activeFragmentReads--;
        drainFragmentReads();
      }
    }

    signal.addEventListener('abort', abort, { once: true });
    pendingFragmentReads.add(start);
    drainFragmentReads();
  });
}

export type CompanionPickedFileInfo = {
  name: string;
  size: number;
  mimeType: string;
};

export type CompanionPickFilesResult =
  | { cancelled: true }
  | { cancelled: false; pickId: string; files: CompanionPickedFileInfo[] };

type CompanionDownloadTransferProps = {
  transferId: string;
  filename: string;
  mimeType: string;
};

export async function downloadCompanionTransfer({
  transferId,
  filename,
  mimeType,
}: CompanionDownloadTransferProps): Promise<
  { cancelled: true } | { cancelled: false; savedName: string }
> {
  if (!companionTransferBridge()) {
    throw new Error(
      'A newer Android Companion APK is required for file downloads.',
    );
  }

  const data = await callCompanionBridge<{
    ok?: boolean;
    cancelled?: boolean;
    savedName?: string;
    error?: string;
  }>({
    request: {
      type: 'transfer_download',
      transferId,
      filename,
      mimeType,
    },
    timeoutMs: 600_000,
  });

  if (data.cancelled === true) {
    return { cancelled: true };
  }

  if (data.error || data.ok !== true) {
    throw new Error(data.error ?? 'File download failed.');
  }

  return { cancelled: false, savedName: data.savedName ?? filename };
}

type CompanionPrepareMediaProps = {
  transferId: string;
  filename: string;
  mimeType: string;
  byteLength: number;
  cacheKey: string;
};

export async function prepareCompanionPiper(
  text: string,
  signal: AbortSignal | null,
): Promise<{
  src: string;
  release: () => void;
}> {
  if (!companionPiperBridge()) {
    throw new Error('A newer Android Companion APK is required for Piper.');
  }

  const data = await callCompanionBridge<{ src?: string; error?: string }>({
    request: { type: 'piper_generate', text },
    timeoutMs: 180_000,
    cancellation: signal ? { signal, type: 'piper_cancel' } : undefined,
  });

  const key = /^\/media\/([a-f0-9]{64})$/.exec(data.src ?? '')?.[1];

  if (data.error || !data.src || !key) {
    throw new Error(data.error ?? 'Invalid Piper audio response.');
  }

  return {
    src: data.src,
    release: () =>
      port?.postMessage(JSON.stringify({ type: 'piper_release', key })),
  };
}

/**
 * Downloads the transfer into the native media cache (buffer-first, resilient
 * to imperfect FIPS connectivity) and returns a same-origin `/media/<hash>`
 * URL the WebView serves locally with range support.
 */
export async function prepareCompanionMedia({
  transferId,
  filename,
  mimeType,
  byteLength,
  cacheKey,
}: CompanionPrepareMediaProps): Promise<string> {
  if (!companionTransferBridge()) {
    throw new Error(
      'A newer Android Companion APK is required for media playback.',
    );
  }

  const data = await callCompanionBridge<{
    ok?: boolean;
    src?: string;
    error?: string;
  }>({
    request: {
      type: 'transfer_prepare_media',
      transferId,
      filename,
      mimeType,
      byteLength,
      cacheKey,
    },
    timeoutMs: 0,
  });

  if (data.error || data.ok !== true || !data.src) {
    throw new Error(data.error ?? 'Media buffering failed.');
  }

  return data.src;
}

type CompanionPickFilesProps = {
  multiple: boolean;
  accept: string | null;
};

export async function pickCompanionFiles({
  multiple,
  accept,
}: CompanionPickFilesProps): Promise<CompanionPickFilesResult> {
  if (!companionTransferBridge()) {
    throw new Error(
      'A newer Android Companion APK is required for file uploads.',
    );
  }

  const data = await callCompanionBridge<{
    cancelled?: boolean;
    pickId?: string;
    files?: CompanionPickedFileInfo[];
    error?: string;
  }>({
    request: {
      type: 'transfer_pick_files',
      multiple,
      accept: accept ?? '',
    },
    timeoutMs: 600_000,
  });

  if (data.error) {
    throw new Error(data.error);
  }

  if (data.cancelled === true || !data.pickId || !Array.isArray(data.files)) {
    return { cancelled: true };
  }

  return {
    cancelled: false,
    pickId: data.pickId,
    files: data.files,
  };
}

export function releaseCompanionPick(pickId: string): void {
  port?.postMessage(
    JSON.stringify({ type: 'transfer_pick_release', id: 0, pickId }),
  );
}

type CompanionUploadTransferProps = {
  pickId: string;
  transferId: string;
};

export async function uploadCompanionTransfer({
  pickId,
  transferId,
}: CompanionUploadTransferProps): Promise<Response> {
  if (!companionTransferBridge()) {
    throw new Error(
      'A newer Android Companion APK is required for file uploads.',
    );
  }

  const result = await callCompanionBridge<{
    status?: number;
    body?: string;
    error?: string;
  }>({
    request: {
      type: 'transfer_upload',
      pickId,
      transferId,
    },
    timeoutMs: 130_000,
  });

  if (result.error || result.status == null) {
    throw new Error(result.error ?? 'File upload failed.');
  }

  return new Response(
    [204, 205, 304].includes(result.status) ? null : (result.body ?? ''),
    {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

type CallCompanionBridgeProps = {
  request: Record<string, unknown>;
  timeoutMs: number;
  cancellation?: { signal: AbortSignal; type: string };
};

function callCompanionBridge<T>({
  request,
  timeoutMs,
  cancellation,
}: CallCompanionBridgeProps): Promise<T> {
  const channel = port;

  if (!channel) {
    return Promise.reject(new Error('Android companion is not linked'));
  }

  const id = ++nextId;

  return new Promise((resolve, reject) => {
    function cancel() {
      if (cancellation) {
        channel?.postMessage(JSON.stringify({ type: cancellation.type, id }));
      }
    }

    function abort() {
      cleanup();
      cancel();
      reject(cancellation?.signal.reason);
    }

    function cleanup() {
      if (timeout !== null) {
        window.clearTimeout(timeout);
      }

      channel?.removeEventListener('message', receive);
      cancellation?.signal.removeEventListener('abort', abort);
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

      try {
        resolve(JSON.parse(message.data) as T);
      } catch {
        reject(new Error('Invalid companion response'));
      }
    }

    cancellation?.signal.throwIfAborted();

    const timeout =
      timeoutMs > 0
        ? window.setTimeout(() => {
            cleanup();
            cancel();
            reject(new Error('Companion request timed out'));
          }, timeoutMs)
        : null;

    channel.addEventListener('message', receive);
    cancellation?.signal.addEventListener('abort', abort, { once: true });
    channel.postMessage(JSON.stringify({ ...request, id }));
  });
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
      signal?.removeEventListener('abort', cancelNative);
    }

    function cancelNative() {
      if (request.type === 'fragment_get') {
        channel?.postMessage(JSON.stringify({ type: 'fragment_cancel', id }));
      }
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
    // The caller aborts immediately, but keep the worker slot until the bridge
    // replies (including after cancellation) or the bridge timeout expires.
    signal?.addEventListener('abort', cancelNative, { once: true });

    try {
      channel.postMessage(JSON.stringify({ ...request, id }));
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
