import { createSignal, onCleanup, onMount, Show } from 'solid-js';

import {
  WEB_TRANSFER_DOWNLOAD_PREFIX,
  webDownloadTransferId,
} from '@src/web/transfer-protocol';
import type { WebElementNode } from '@src/web/ui-schema';

import {
  isAndroidCompanion,
  prepareCompanionMedia,
} from '../../socket/companion';
import { buildAuthHeaders } from '../../utils';

import { elementClass, elementStyle, elementUi } from './element-helpers';

type MediaState = 'buffering' | 'ready' | 'error';

type WritableLike = {
  write: (data: Uint8Array | Blob) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
};

type FileHandleLike = {
  getFile: () => Promise<File>;
  createWritable: (options?: {
    keepExistingData?: boolean;
  }) => Promise<WritableLike>;
};

type DirHandleLike = {
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<DirHandleLike>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<FileHandleLike>;
};

const OPFS_DIR = 'appweaver-media-v1';

async function sha256Hex(text: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(text),
    );

    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  let hash = 0x811c9dc5;

  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, '0');
}

function hasOpfs(): boolean {
  const storage = navigator.storage as unknown as {
    getDirectory?: unknown;
  };

  return typeof storage.getDirectory === 'function';
}

type ResolveBufferedProps = {
  element: WebElementNode;
  transferId: string;
  onProgress: (percent: number | null) => void;
  signal: AbortSignal;
};

async function fetchMediaResponse(
  props: ResolveBufferedProps,
): Promise<Response> {
  const url = props.element.props?.src ?? '';
  const headers = await buildAuthHeaders(url, 'GET');

  const response = await fetch(url, {
    method: 'GET',
    headers,
    signal: props.signal,
  });

  if (!response.ok) {
    throw new Error(`Media download failed (${response.status})`);
  }

  return response;
}

async function resolveDesktopBufferedSrc(
  props: ResolveBufferedProps,
): Promise<string> {
  const elementProps = props.element.props;

  const cacheKey =
    elementProps?.mediaCacheKey ?? props.element.props?.src ?? props.transferId;

  const expectedBytes = elementProps?.mediaByteLength ?? null;

  if (hasOpfs()) {
    try {
      const storage = navigator.storage as unknown as {
        getDirectory: () => Promise<DirHandleLike>;
      };

      const rootDir = await storage.getDirectory();

      const dir = await rootDir.getDirectoryHandle(OPFS_DIR, {
        create: true,
      });

      const hash = await sha256Hex(cacheKey);
      const handle = await dir.getFileHandle(hash, { create: true });
      const existing = await handle.getFile();

      if (
        expectedBytes !== null &&
        expectedBytes > 0 &&
        existing.size === expectedBytes
      ) {
        return URL.createObjectURL(existing);
      }

      const response = await fetchMediaResponse(props);

      const writable = await handle.createWritable({
        keepExistingData: false,
      });

      try {
        if (response.body) {
          const reader = response.body.getReader();
          let received = 0;

          for (;;) {
            const { done, value } = await reader.read();

            if (done) {
              break;
            }

            received += value.byteLength;
            await writable.write(value);

            props.onProgress(
              expectedBytes !== null && expectedBytes > 0
                ? Math.min(100, Math.floor((received / expectedBytes) * 100))
                : null,
            );
          }
        } else {
          const blob = await response.blob();

          await writable.write(blob);
          props.onProgress(100);
        }

        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => undefined);
        throw error;
      }

      props.onProgress(100);

      return URL.createObjectURL(await handle.getFile());
    } catch (error) {
      if (props.signal.aborted) {
        throw error;
      }
      // Fall through to an in-memory blob when OPFS is unavailable/full.
    }
  }

  const response = await fetchMediaResponse(props);

  if (response.body && expectedBytes !== null && expectedBytes > 0) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      received += value.byteLength;
      chunks.push(value);

      props.onProgress(
        Math.min(100, Math.floor((received / expectedBytes) * 100)),
      );
    }

    const blob = new Blob(chunks as BlobPart[], {
      type: elementProps?.mediaMimeType ?? 'application/octet-stream',
    });

    return URL.createObjectURL(blob);
  }

  return URL.createObjectURL(await response.blob());
}

async function resolveCompanionBufferedSrc(
  props: ResolveBufferedProps,
): Promise<string> {
  const elementProps = props.element.props;

  return prepareCompanionMedia({
    transferId: props.transferId,
    filename: elementProps?.alt ?? 'media',
    mimeType: elementProps?.mediaMimeType ?? 'application/octet-stream',
    byteLength: elementProps?.mediaByteLength ?? 0,
    cacheKey: elementProps?.mediaCacheKey ?? props.transferId,
  });
}

export function WebMediaElement(props: { element: WebElementNode }) {
  const elementProps = props.element.props;
  const directSrc = elementProps?.src ?? '';
  const transferId = webDownloadTransferId(directSrc);
  const isBuffered = directSrc.startsWith(WEB_TRANSFER_DOWNLOAD_PREFIX);
  const kind = props.element.tag === 'video' ? 'video' : 'audio';

  const [state, setState] = createSignal<MediaState>(
    isBuffered ? 'buffering' : 'ready',
  );

  const [progress, setProgress] = createSignal<number | null>(null);

  const [resolvedSrc, setResolvedSrc] = createSignal<string>(
    isBuffered ? '' : directSrc,
  );

  let disposed = false;

  const controller =
    typeof AbortController === 'undefined' ? null : new AbortController();

  onCleanup(() => {
    disposed = true;
    controller?.abort();
    const src = resolvedSrc();

    if (src.startsWith('blob:')) {
      URL.revokeObjectURL(src);
    }
  });

  onMount(() => {
    if (!isBuffered) {
      return;
    }

    void (async () => {
      try {
        if (transferId === null) {
          throw new Error('Invalid media transfer.');
        }

        const resolveProps: ResolveBufferedProps = {
          element: props.element,
          transferId,
          onProgress: (percent) => {
            if (!disposed) {
              setProgress(percent);
            }
          },
          signal: controller?.signal ?? new AbortController().signal,
        };

        const src = isAndroidCompanion
          ? await resolveCompanionBufferedSrc(resolveProps)
          : await resolveDesktopBufferedSrc(resolveProps);

        if (disposed) {
          if (src.startsWith('blob:')) {
            URL.revokeObjectURL(src);
          }

          return;
        }

        setResolvedSrc(src);
        setState('ready');
      } catch {
        if (!disposed) {
          setState('error');
        }
      }
    })();
  });

  const bufferingLabel = () =>
    progress() === null
      ? 'Buffering media…'
      : `Buffering media… ${progress()}%`;

  const mediaElement = (src: string) =>
    kind === 'video' ? (
      <video
        class={elementClass(props.element)}
        data-ui={elementUi(props.element)}
        style={elementStyle(props.element)}
        src={src}
        poster={elementProps?.poster}
        controls
        preload="metadata"
        playsinline
        aria-label={elementProps?.alt}
      />
    ) : (
      <audio
        class={elementClass(props.element)}
        data-ui={elementUi(props.element)}
        style={elementStyle(props.element)}
        src={src}
        controls
        preload="metadata"
        aria-label={elementProps?.alt}
      />
    );

  return (
    <>
      <Show when={state() === 'ready'}>{mediaElement(resolvedSrc())}</Show>
      <Show when={state() === 'buffering'}>
        <div class="web-media-buffering" aria-live="polite">
          {bufferingLabel()}
        </div>
      </Show>
      <Show when={state() === 'error'}>
        <div class="web-media-error">Could not buffer media for playback.</div>
      </Show>
    </>
  );
}
