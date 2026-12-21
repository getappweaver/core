import { randomBytes } from 'node:crypto';

import { debug } from '@src/logger';

import {
  WEB_TRANSFER_DEFAULT_MAX_UPLOAD_BYTES,
  WEB_TRANSFER_DEFAULT_MAX_UPLOAD_FILES,
  type WebTransferUploadResult,
} from './transfer-protocol';

export type WebDownloadPayload = {
  filename: string;
  mimeType: string;
  body:
    Blob | ReadableStream<Uint8Array<ArrayBuffer>> | Uint8Array<ArrayBuffer>;
  byteLength: number | null;
};

export type WebDownloadReader = (
  signal: AbortSignal,
) => WebDownloadPayload | Promise<WebDownloadPayload>;

export type WebUploadedFileInput = {
  originalName: string;
  mimeType: string;
  file: File;
};

export type WebUploadWriteProps = {
  files: WebUploadedFileInput[];
  signal: AbortSignal;
};

export type WebUploadHandler = {
  maxBytes: number;
  maxFiles: number;
  write: (props: WebUploadWriteProps) => Promise<WebTransferUploadResult>;
};

type DownloadEntry = {
  read: WebDownloadReader;
  expiresAt: number;
};

type UploadEntry = {
  handler: WebUploadHandler;
  expiresAt: number;
};

const DOWNLOAD_TTL_MS = 10 * 60 * 1000;
const UPLOAD_TTL_MS = 5 * 60 * 1000;
const MAX_REGISTERED = 256;
const MAX_IN_FLIGHT = 4;
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

const downloads = new Map<string, DownloadEntry>();
const uploads = new Map<string, UploadEntry>();
let downloadsInFlight = 0;
let uploadsInFlight = 0;

const baseHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function pruneExpired<T extends { expiresAt: number }>(
  map: Map<string, T>,
  now: number,
): void {
  for (const [id, entry] of map) {
    if (entry.expiresAt <= now) {
      map.delete(id);
    }
  }
}

function encodeContentDisposition(filename: string): string {
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/["\\]/g, '_')
      .trim() || 'download';

  const encoded = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/** Register a short-lived binary download reader. Capture scope on the host. */
export function registerWebDownload(read: WebDownloadReader): string {
  const now = Date.now();
  pruneExpired(downloads, now);

  const id = randomBytes(16).toString('hex');
  const oldest = downloads.keys().next().value;

  if (downloads.size >= MAX_REGISTERED && oldest !== undefined) {
    downloads.delete(oldest);
  }

  downloads.set(id, { read, expiresAt: now + DOWNLOAD_TTL_MS });

  return id;
}

/** Register a short-lived one-shot upload writer. Capture scope on the host. */
export function registerWebUpload(handler: WebUploadHandler): string {
  const now = Date.now();
  pruneExpired(uploads, now);

  const id = randomBytes(16).toString('hex');
  const oldest = uploads.keys().next().value;

  if (uploads.size >= MAX_REGISTERED && oldest !== undefined) {
    uploads.delete(oldest);
  }

  uploads.set(id, {
    handler: {
      maxBytes: Math.min(
        Math.max(1, handler.maxBytes),
        WEB_TRANSFER_DEFAULT_MAX_UPLOAD_BYTES,
      ),
      maxFiles: Math.min(
        Math.max(1, handler.maxFiles),
        WEB_TRANSFER_DEFAULT_MAX_UPLOAD_FILES,
      ),
      write: handler.write,
    },
    expiresAt: now + UPLOAD_TTL_MS,
  });

  return id;
}

/** Call only after authenticating the workspace owner or a linked device. */
export async function serveWebDownload(
  id: string,
  requestSignal: AbortSignal,
): Promise<Response> {
  const now = Date.now();
  pruneExpired(downloads, now);

  const entry = downloads.get(id);

  if (!entry) {
    return Response.json(
      { error: 'Download expired or unavailable. Try downloading again.' },
      { status: 404, headers: baseHeaders },
    );
  }

  if (downloadsInFlight >= MAX_IN_FLIGHT) {
    return Response.json(
      { error: 'Too many downloads in progress. Try again shortly.' },
      { status: 429, headers: baseHeaders },
    );
  }

  downloadsInFlight++;
  const started = performance.now();

  try {
    requestSignal.throwIfAborted();
    const payload = await entry.read(requestSignal);
    requestSignal.throwIfAborted();

    const headers = new Headers(baseHeaders);

    headers.set('Content-Type', payload.mimeType || 'application/octet-stream');

    headers.set(
      'Content-Disposition',
      encodeContentDisposition(payload.filename),
    );

    if (payload.byteLength !== null) {
      headers.set('Content-Length', String(payload.byteLength));
    }

    debug('[web] Transfer download prepared', {
      transfer: id.slice(-12),
      filename: payload.filename,
      bytes: payload.byteLength,
      elapsedMs: Math.round(performance.now() - started),
    });

    return new Response(payload.body, { status: 200, headers });
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim().length > 0
        ? err.message
        : 'Download failed.';

    debug('[web] Transfer download failed', {
      transfer: id.slice(-12),
      error: message,
    });

    return Response.json(
      { error: message },
      {
        status: requestSignal.aborted ? 503 : 500,
        headers: baseHeaders,
      },
    );
  } finally {
    downloadsInFlight--;
  }
}

/** Call only after authenticating the workspace owner or a linked device. */
export async function serveWebUpload(
  id: string,
  req: Request,
): Promise<Response> {
  const now = Date.now();
  pruneExpired(uploads, now);

  const entry = uploads.get(id);

  if (!entry) {
    return Response.json(
      { error: 'Upload session expired or unavailable. Try uploading again.' },
      { status: 404, headers: baseHeaders },
    );
  }

  if (uploadsInFlight >= MAX_IN_FLIGHT) {
    return Response.json(
      { error: 'Too many uploads in progress. Try again shortly.' },
      { status: 429, headers: baseHeaders },
    );
  }

  // Consume one-shot upload token so it cannot be replayed.
  uploads.delete(id);

  const { handler } = entry;
  const contentLengthRaw = req.headers.get('Content-Length');

  if (contentLengthRaw !== null) {
    const declaredBytes = Number.parseInt(contentLengthRaw, 10);

    if (
      Number.isFinite(declaredBytes) &&
      declaredBytes > handler.maxBytes + MULTIPART_OVERHEAD_BYTES
    ) {
      return Response.json(
        {
          error: `Upload exceeds maximum size of ${Math.round(handler.maxBytes / (1024 * 1024))} MB.`,
        },
        { status: 413, headers: baseHeaders },
      );
    }
  }

  uploadsInFlight++;
  const started = performance.now();

  try {
    req.signal.throwIfAborted();

    let formData: FormData;

    try {
      formData = await req.formData();
    } catch {
      return Response.json(
        { error: 'Invalid multipart upload body.' },
        { status: 400, headers: baseHeaders },
      );
    }

    const files: WebUploadedFileInput[] = [];
    let totalBytes = 0;

    for (const [, value] of formData.entries()) {
      const entryValue: unknown = value;

      if (!(entryValue instanceof File)) {
        continue;
      }

      files.push({
        originalName: entryValue.name,
        mimeType: entryValue.type || 'application/octet-stream',
        file: entryValue,
      });

      totalBytes += entryValue.size;

      if (files.length > handler.maxFiles) {
        return Response.json(
          { error: `Too many files (maximum ${handler.maxFiles} per upload).` },
          { status: 400, headers: baseHeaders },
        );
      }

      if (totalBytes > handler.maxBytes) {
        return Response.json(
          {
            error: `Upload exceeds maximum size of ${Math.round(handler.maxBytes / (1024 * 1024))} MB.`,
          },
          { status: 413, headers: baseHeaders },
        );
      }
    }

    if (files.length === 0) {
      return Response.json(
        { error: 'No files provided.' },
        { status: 400, headers: baseHeaders },
      );
    }

    req.signal.throwIfAborted();

    const result = await handler.write({ files, signal: req.signal });

    debug('[web] Transfer upload completed', {
      transfer: id.slice(-12),
      count: result.files.length,
      totalBytes,
      elapsedMs: Math.round(performance.now() - started),
    });

    return Response.json(result, { status: 200, headers: baseHeaders });
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim().length > 0
        ? err.message
        : 'Upload failed.';

    debug('[web] Transfer upload failed', {
      transfer: id.slice(-12),
      error: message,
    });

    return Response.json(
      { error: message },
      {
        status: req.signal.aborted ? 503 : 500,
        headers: baseHeaders,
      },
    );
  } finally {
    uploadsInFlight--;
  }
}
