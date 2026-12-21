/**
 * Capability: workspace-file-upload:v1
 * Added in AppWeaver core: 15.23.0
 *
 * Prepares a workspace destination to receive uploaded files (e.g. from the
 * chat composer) through the core opaque HTTP transfer registry.
 */
import { z } from 'zod';

import { WebTransferUploadHandleSchema } from '@src/web/transfer-protocol';

import { defineCapability } from './types';

export const WorkspaceFileUploadInputV1Schema = z.object({
  target: z.enum(['composer']).default('composer'),
});

export const WorkspaceFileUploadOutputV1Schema = WebTransferUploadHandleSchema;

export const WorkspaceFileUploadV1 = defineCapability({
  capability: { name: 'workspace-file-upload', version: 1 },
  addedInCoreVersion: '15.23.0',
  operations: {
    prepare: {
      id: 'capability:v1:workspace-file-upload.prepare',
      required: true,
      inputSchema: WorkspaceFileUploadInputV1Schema,
      outputSchema: WorkspaceFileUploadOutputV1Schema,
    },
  },
});

export type WorkspaceFileUploadInputV1 = z.infer<
  typeof WorkspaceFileUploadInputV1Schema
>;
export type WorkspaceFileUploadOutputV1 = z.infer<
  typeof WorkspaceFileUploadOutputV1Schema
>;
