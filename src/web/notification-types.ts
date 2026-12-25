import { z } from 'zod';

import { ResourceAddressSchema } from '@src/capabilities/resource-view.v1';
import { WebActionSchema } from '@src/web/ui-schema';

export const NotificationInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(2000).optional(),
  action: z
    .object({
      label: z.string().trim().min(1).max(100),
      address: ResourceAddressSchema,
    })
    .optional(),
  actions: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        action: WebActionSchema,
      }),
    )
    .max(3)
    .optional(),
  dedupeKey: z.string().min(1).max(500).optional(),
  dismissible: z.boolean().optional(),
});

export type NotificationInput = z.infer<typeof NotificationInputSchema>;

export type InboxNotification = Omit<
  NotificationInput,
  'dedupeKey' | 'dismissible'
> & {
  id: string;
  source: string;
  createdAt: number;
  dismissible: boolean;
};

export type NotificationInbox = {
  count: number;
  items: InboxNotification[];
};
