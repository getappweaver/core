import { z } from 'zod';

export const WEB_TRANSFER_DOWNLOAD_PREFIX = '/api/web-transfers/v1/download/';
export const WEB_TRANSFER_UPLOAD_PREFIX = '/api/web-transfers/v1/upload/';
export const WEB_TRANSFER_DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const WEB_TRANSFER_DEFAULT_MAX_UPLOAD_FILES = 20;

const idPattern = /^[a-f0-9]{32}$/;

const safeFilename = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^/\\]+$/)
  .refine((value) =>
    [...value].every((character) => character.charCodeAt(0) >= 32),
  );

export const WebTransferDownloadHandleSchema = z.object({
  transferId: z.string().regex(idPattern),
  filename: safeFilename,
  mimeType: z.string().min(1).max(200),
  byteLength: z.number().int().nonnegative(),
});

export type WebTransferDownloadHandle = z.infer<
  typeof WebTransferDownloadHandleSchema
>;

export const WebTransferUploadHandleSchema = z.object({
  transferId: z.string().regex(idPattern),
  maxBytes: z.number().int().positive(),
  maxFiles: z.number().int().positive(),
  multiple: z.boolean(),
  accept: z.string().nullable(),
});

export type WebTransferUploadHandle = z.infer<
  typeof WebTransferUploadHandleSchema
>;

export const WebTransferUploadedFileSchema = z.object({
  name: z.string().min(1),
  relativePath: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  renamed: z.boolean(),
});

export type WebTransferUploadedFile = z.infer<
  typeof WebTransferUploadedFileSchema
>;

export const WebTransferUploadResultSchema = z.object({
  ok: z.literal(true),
  files: z.array(WebTransferUploadedFileSchema),
  message: z.string().min(1),
  revealPath: z.string().min(1).nullable(),
});

export type WebTransferUploadResult = z.infer<
  typeof WebTransferUploadResultSchema
>;

export function webDownloadTransferTarget(id: string): string {
  if (!idPattern.test(id)) {
    throw new Error('Invalid download transfer ID');
  }

  return WEB_TRANSFER_DOWNLOAD_PREFIX + id;
}

export function webDownloadTransferId(target: string): string | null {
  if (!target.startsWith(WEB_TRANSFER_DOWNLOAD_PREFIX)) {
    return null;
  }

  const id = target.slice(WEB_TRANSFER_DOWNLOAD_PREFIX.length);

  return idPattern.test(id) ? id : null;
}

export function webUploadTransferTarget(id: string): string {
  if (!idPattern.test(id)) {
    throw new Error('Invalid upload transfer ID');
  }

  return WEB_TRANSFER_UPLOAD_PREFIX + id;
}

export function webUploadTransferId(target: string): string | null {
  if (!target.startsWith(WEB_TRANSFER_UPLOAD_PREFIX)) {
    return null;
  }

  const id = target.slice(WEB_TRANSFER_UPLOAD_PREFIX.length);

  return idPattern.test(id) ? id : null;
}
