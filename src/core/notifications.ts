import {
  closeSourceNotification,
  insertNotification,
  type NotificationSource,
} from '@src/db/notifications';
import { publishFragmentInvalidation } from '@src/web/fragment-invalidations';
import type { NotificationInput } from '@src/web/notification-types';

export const NOTIFICATION_INBOX_REFRESH_KEY = 'core:notifications';

export type NotificationPublisher = {
  publish: (input: NotificationInput) => Promise<string>;
  close: (dedupeKey: string) => Promise<void>;
};

type CreateNotificationPublisherProps = NotificationSource & {
  flush: (() => Promise<unknown>) | null;
};

/** Call after any app-owned data the notification refers to has committed. */
export function createNotificationPublisher({
  flush,
  ...scope
}: CreateNotificationPublisherProps): NotificationPublisher {
  async function publishChange(): Promise<void> {
    publishFragmentInvalidation(NOTIFICATION_INBOX_REFRESH_KEY);
    await flush?.();
  }

  return {
    async publish(input) {
      const { id, created } = insertNotification(scope, input);

      if (created) {
        await publishChange();
      }

      return id;
    },
    async close(dedupeKey) {
      if (closeSourceNotification(scope, dedupeKey)) {
        await publishChange();
      }
    },
  };
}
