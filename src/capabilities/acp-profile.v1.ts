/** ACP profile capability, introduced in AppWeaver core 15.20.0. */
import { isAbsolute } from 'node:path';

import { z } from 'zod';

import { WorkspaceTargetSchema } from '@src/db/shared';

import { defineCapability } from './types';

const AcpLaunchArgumentSchema = z
  .string()
  .max(4_096)
  .refine(
    (argument) => !argument.includes('\0'),
    'Launch arguments must not contain NUL characters',
  );

export const AcpStdioLaunchSchema = z.strictObject({
  transport: z.literal('stdio'),
  executable: AcpLaunchArgumentSchema.refine(
    isAbsolute,
    'Expected an absolute executable path',
  ),
  args: z.array(AcpLaunchArgumentSchema).max(32),
});

export const AcpProfileV1 = defineCapability({
  capability: { name: 'acp-profile', version: 1 },
  addedInCoreVersion: '15.20.0',
  operations: {
    'resolve-launch': {
      id: 'capability:v1:acp-profile.resolve-launch',
      required: true,
      inputSchema: z.strictObject({ workspaceTarget: WorkspaceTargetSchema }),
      outputSchema: z.discriminatedUnion('status', [
        z.strictObject({
          status: z.literal('ready'),
          launch: AcpStdioLaunchSchema,
        }),
        z.strictObject({
          status: z.literal('unavailable'),
          reason: z.string().trim().min(1).max(500),
        }),
      ]),
    },
  },
});
