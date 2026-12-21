import {
  WebTransferDownloadHandleSchema,
  WebTransferUploadHandleSchema,
  WebTransferUploadResultSchema,
  webDownloadTransferTarget,
  webUploadTransferTarget,
  type WebTransferDownloadHandle,
  type WebTransferUploadHandle,
  type WebTransferUploadResult,
} from '@src/web/transfer-protocol';

import {
  downloadCompanionTransfer,
  isAndroidCompanion,
  pickCompanionFiles,
  releaseCompanionPick,
  uploadCompanionTransfer,
  type CompanionPickedFileInfo,
} from '../socket/companion';
import { buildAuthHeaders } from '../utils';

import { downloadBlobFile } from './download';

export function parseTransferDownloadHandle(
  text: string,
): WebTransferDownloadHandle | null {
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }

  const parsed = WebTransferDownloadHandleSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}

export function parseTransferUploadHandle(
  text: string,
): WebTransferUploadHandle {
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(text || 'Command did not return an upload session.');
  }

  const parsed = WebTransferUploadHandleSchema.safeParse(value);

  if (!parsed.success) {
    throw new Error('Command returned an invalid upload session.');
  }

  return parsed.data;
}

type PickLocalFilesProps = {
  multiple: boolean;
  accept: string | null;
};

/**
 * Must be called synchronously inside a user click gesture so Safari and
 * mobile browsers preserve user activation when opening the OS file picker.
 */
export function pickLocalFiles({
  multiple,
  accept,
}: PickLocalFilesProps): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    input.style.display = 'none';

    if (accept !== null && accept.trim().length > 0) {
      input.accept = accept;
    }

    const supportsCancelEvent = 'oncancel' in input;
    let settled = false;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (files: File[]) => {
      if (settled) {
        return;
      }

      settled = true;

      if (focusTimer !== null) {
        clearTimeout(focusTimer);
        focusTimer = null;
      }

      if (!supportsCancelEvent) {
        window.removeEventListener('focus', onWindowFocus);
      }

      input.remove();
      resolve(files);
    };

    const onWindowFocus = () => {
      focusTimer = setTimeout(() => {
        finish(Array.from(input.files ?? []));
      }, 1000);
    };

    input.addEventListener('change', () => {
      finish(Array.from(input.files ?? []));
    });

    input.addEventListener('cancel', () => {
      finish([]);
    });

    if (!supportsCancelEvent) {
      window.addEventListener('focus', onWindowFocus);
    }

    document.body.append(input);
    input.click();
  });
}

async function extractErrorMessage(
  res: Response,
  fallback: string,
): Promise<string> {
  const contentType = res.headers.get('Content-Type') ?? '';

  if (contentType.includes('application/json')) {
    try {
      const data = (await res.json()) as { error?: unknown };

      if (typeof data.error === 'string' && data.error.trim().length > 0) {
        return data.error;
      }
    } catch {
      // ignore invalid JSON error payload
    }
  }

  return `${fallback} (${res.status})`;
}

export async function downloadWebTransfer(
  handle: WebTransferDownloadHandle,
): Promise<void> {
  if (isAndroidCompanion) {
    await downloadCompanionTransfer({
      transferId: handle.transferId,
      filename: handle.filename,
      mimeType: handle.mimeType,
    });

    return;
  }

  const url = webDownloadTransferTarget(handle.transferId);
  const headers = await buildAuthHeaders(url, 'GET');
  const res = await fetch(url, { method: 'GET', headers });

  if (!res.ok) {
    throw new Error(await extractErrorMessage(res, 'File download failed'));
  }

  const blob = await res.blob();
  downloadBlobFile({ blob, filename: handle.filename });
}

type ValidateUploadFilesProps = {
  handle: WebTransferUploadHandle;
  fileSizes: number[];
};

function validateUploadFiles({
  handle,
  fileSizes,
}: ValidateUploadFilesProps): void {
  if (fileSizes.length === 0) {
    throw new Error('No files selected.');
  }

  if (fileSizes.length > handle.maxFiles) {
    throw new Error(
      `Too many files selected (maximum ${handle.maxFiles} per upload).`,
    );
  }

  const totalBytes = fileSizes.reduce(
    (sum, size) => sum + (size > 0 ? size : 0),
    0,
  );

  if (totalBytes > handle.maxBytes) {
    throw new Error(
      `Selected files exceed maximum upload size of ${Math.round(handle.maxBytes / (1024 * 1024))} MB.`,
    );
  }
}

async function parseUploadResultResponse(
  res: Response,
): Promise<WebTransferUploadResult> {
  if (!res.ok) {
    throw new Error(await extractErrorMessage(res, 'File upload failed'));
  }

  const raw: unknown = await res.json();
  const parsed = WebTransferUploadResultSchema.safeParse(raw);

  if (!parsed.success) {
    throw new Error('Server returned an invalid upload response.');
  }

  return parsed.data;
}

type UploadWebTransferProps = {
  handle: WebTransferUploadHandle;
  files: File[];
};

export async function uploadWebTransfer({
  handle,
  files,
}: UploadWebTransferProps): Promise<WebTransferUploadResult> {
  validateUploadFiles({
    handle,
    fileSizes: files.map((file) => file.size),
  });

  const formData = new FormData();

  for (const file of files) {
    formData.append('file', file, file.name);
  }

  const url = webUploadTransferTarget(handle.transferId);
  const headers = await buildAuthHeaders(url, 'POST');

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: formData,
  });

  return parseUploadResultResponse(res);
}

type UploadCompanionPickedFilesProps = {
  handle: WebTransferUploadHandle;
  pickId: string;
  files: CompanionPickedFileInfo[];
};

export async function uploadCompanionPickedFiles({
  handle,
  pickId,
  files,
}: UploadCompanionPickedFilesProps): Promise<WebTransferUploadResult> {
  try {
    validateUploadFiles({
      handle,
      fileSizes: files.map((file) => file.size),
    });
  } catch (error) {
    releaseCompanionPick(pickId);
    throw error;
  }

  const res = await uploadCompanionTransfer({
    pickId,
    transferId: handle.transferId,
  });

  return parseUploadResultResponse(res);
}

export { pickCompanionFiles, releaseCompanionPick };
