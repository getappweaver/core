import { createEffect, createSignal, onCleanup } from 'solid-js';

import {
  WebTransferUploadHandleSchema,
  type WebTransferUploadHandle,
} from '@src/web/transfer-protocol';

import {
  isAndroidCompanion,
  onCompanionPastedFiles,
  type CompanionPickedFileInfo,
} from '../socket/companion';
import type { PendingRequest } from '../socket/types';
import {
  pickCompanionFiles,
  pickLocalFiles,
  releaseCompanionPick,
  uploadCompanionPickedFiles,
  uploadWebTransfer,
} from '../utils/transfer';

export type UseComposerUploadProps = {
  textareaRef: () => HTMLTextAreaElement | undefined;
  composerText: () => string;
  setComposerText: (value: string) => void;
  wsConnected: () => boolean;
  pendingRequests: Map<string, PendingRequest>;
  sendSocketMessage: (message: unknown) => void;
  createId: () => string;
  timelineId: () => string;
  appendSystemMessage: (message: string) => void;
};

export type ComposerUploadHook = {
  uploadEnabled: () => boolean;
  uploading: () => boolean;
  uploadFromPicker: () => void;
  uploadFiles: (files: File[]) => Promise<void>;
};

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
};

function normalizeInputFiles(files: File[]): File[] {
  return files.map((file) => {
    const trimmed = file.name.trim();

    if (trimmed.length > 0 && trimmed !== 'blob') {
      return file;
    }

    const mime = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
    const ext = MIME_EXTENSIONS[mime] ?? '.bin';
    const prefix = mime.startsWith('image/') ? 'pasted-image' : 'pasted-file';

    return new File([file], `${prefix}${ext}`, {
      type: file.type || 'application/octet-stream',
    });
  });
}

export function useComposerUpload(
  props: UseComposerUploadProps,
): ComposerUploadHook {
  const [uploadEnabled, setUploadEnabled] = createSignal(false);
  const [uploading, setUploading] = createSignal(false);

  const [capabilityCheckState, setCapabilityCheckState] = createSignal<
    'idle' | 'pending' | 'done'
  >('idle');

  let capabilityRequestId: string | null = null;

  createEffect(() => {
    const connected = props.wsConnected();

    if (!connected) {
      if (capabilityRequestId !== null) {
        props.pendingRequests.delete(capabilityRequestId);
        capabilityRequestId = null;
      }

      setCapabilityCheckState('idle');

      return;
    }

    if (capabilityCheckState() !== 'idle') {
      return;
    }

    const requestId = props.createId();
    capabilityRequestId = requestId;
    setCapabilityCheckState('pending');

    props.pendingRequests.set(requestId, {
      suppressErrorUi: true,
      onCapabilityProvidersResult: (message) => {
        if (capabilityRequestId !== requestId) {
          return;
        }

        capabilityRequestId = null;
        setCapabilityCheckState('done');
        setUploadEnabled(message.providers.length > 0);
      },
      onError: () => {
        if (capabilityRequestId !== requestId) {
          return;
        }

        capabilityRequestId = null;
        setCapabilityCheckState('done');
        setUploadEnabled(false);
      },
    });

    try {
      props.sendSocketMessage({
        type: 'list_capability_providers',
        requestId,
        capability: { name: 'workspace-file-upload', version: 1 },
      });
    } catch {
      props.pendingRequests.delete(requestId);
      capabilityRequestId = null;
      setCapabilityCheckState('done');
      setUploadEnabled(false);
    }
  });

  onCleanup(() => {
    if (capabilityRequestId !== null) {
      props.pendingRequests.delete(capabilityRequestId);
      capabilityRequestId = null;
    }
  });

  function prepareUploadHandle(): Promise<WebTransferUploadHandle> {
    if (!props.wsConnected()) {
      return Promise.reject(new Error('Not connected to AppWeaver.'));
    }

    const requestId = props.createId();

    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        props.pendingRequests.delete(requestId);
        reject(new Error('Timed out preparing file upload.'));
      }, 30_000);

      props.pendingRequests.set(requestId, {
        suppressErrorUi: true,
        onCapabilityResult: (message) => {
          window.clearTimeout(timeout);
          props.pendingRequests.delete(requestId);

          const parsed = WebTransferUploadHandleSchema.safeParse(
            message.output,
          );

          if (!parsed.success) {
            reject(new Error('Invalid upload session returned by server.'));

            return;
          }

          resolve(parsed.data);
        },
        onError: (errorMessage) => {
          window.clearTimeout(timeout);
          props.pendingRequests.delete(requestId);

          reject(
            new Error(errorMessage.message || 'Could not prepare file upload.'),
          );
        },
      });

      try {
        props.sendSocketMessage({
          type: 'run_capability',
          requestId,
          timelineId: props.timelineId(),
          operation: 'capability:v1:workspace-file-upload.prepare',
          input: { target: 'composer' },
          consumerAlias: 'core:composer',
          selection: 'auto',
          resultFormat: 'json',
        });
      } catch (error) {
        window.clearTimeout(timeout);
        props.pendingRequests.delete(requestId);

        reject(
          error instanceof Error
            ? error
            : new Error('Failed to request file upload.'),
        );
      }
    });
  }

  function insertMentionPaths(relativePaths: string[]): void {
    if (relativePaths.length === 0) {
      return;
    }

    const tokens = relativePaths.map((path) => `@${path}`).join(' ');
    const current = props.composerText();
    const textarea = props.textareaRef();

    if (
      textarea &&
      typeof textarea.selectionStart === 'number' &&
      typeof textarea.selectionEnd === 'number'
    ) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const before = current.slice(0, start);
      const after = current.slice(end);
      const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
      const needsTrailingSpace = after.length === 0 || !/^\s/.test(after);

      const inserted = `${needsLeadingSpace ? ' ' : ''}${tokens}${needsTrailingSpace ? ' ' : ''}`;
      const next = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;

      props.setComposerText(next);

      queueMicrotask(() => {
        textarea.setSelectionRange(nextCursor, nextCursor);
      });

      return;
    }

    const needsLeadingSpace = current.length > 0 && !/\s$/.test(current);

    props.setComposerText(
      `${current}${needsLeadingSpace ? ' ' : ''}${tokens} `,
    );
  }

  async function uploadFiles(rawFiles: File[]): Promise<void> {
    if (!uploadEnabled() || uploading() || rawFiles.length === 0) {
      return;
    }

    if (isAndroidCompanion) {
      props.appendSystemMessage(
        'Use the attach button to upload files in the Android Companion app.',
      );

      return;
    }

    setUploading(true);

    try {
      const handle = await prepareUploadHandle();
      const files = normalizeInputFiles(rawFiles);
      const result = await uploadWebTransfer({ handle, files });

      insertMentionPaths(result.files.map((item) => item.relativePath));
    } catch (error) {
      props.appendSystemMessage(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setUploading(false);
    }
  }

  async function uploadCompanionPick(
    pickId: string,
    files: CompanionPickedFileInfo[],
  ): Promise<void> {
    if (!uploadEnabled() || uploading() || files.length === 0) {
      releaseCompanionPick(pickId);

      return;
    }

    let pickIdToRelease: string | null = pickId;
    setUploading(true);

    try {
      const handle = await prepareUploadHandle();
      pickIdToRelease = null;

      const result = await uploadCompanionPickedFiles({
        handle,
        pickId,
        files,
      });

      insertMentionPaths(result.files.map((item) => item.relativePath));
    } catch (error) {
      if (pickIdToRelease !== null) {
        releaseCompanionPick(pickIdToRelease);
      }

      props.appendSystemMessage(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setUploading(false);
    }
  }

  onCleanup(
    isAndroidCompanion
      ? onCompanionPastedFiles(({ pickId, files }) => {
          void uploadCompanionPick(pickId, files);
        })
      : () => {},
  );

  function uploadFromPicker(): void {
    if (!uploadEnabled() || uploading()) {
      return;
    }

    if (isAndroidCompanion) {
      void (async () => {
        try {
          const picked = await pickCompanionFiles({
            multiple: true,
            accept: null,
          });

          if (picked.cancelled || picked.files.length === 0) {
            return;
          }

          await uploadCompanionPick(picked.pickId, picked.files);
        } catch (error) {
          props.appendSystemMessage(
            error instanceof Error ? error.message : String(error),
          );
        }
      })();

      return;
    }

    // Open the native picker synchronously inside the user gesture.
    const filesPromise = pickLocalFiles({ multiple: true, accept: null });

    void (async () => {
      const files = await filesPromise;

      if (files.length === 0) {
        return;
      }

      await uploadFiles(files);
    })();
  }

  return {
    uploadEnabled,
    uploading,
    uploadFromPicker,
    uploadFiles,
  };
}
