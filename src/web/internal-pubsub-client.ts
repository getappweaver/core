import { finalizeEvent } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';

import { debug } from '@src/logger';

import {
  drainPendingFragmentInvalidationKeys,
  INTERNAL_PUBSUB_PATH,
} from './fragment-invalidations';
import { resolvePort } from './server';

type FlushPendingFragmentInvalidationsProps = {
  botKeyHex: string;
  timeoutMs: number;
};

type ServerReply = {
  type?: unknown;
  requestId?: unknown;
};

function parseServerReply(data: unknown): ServerReply | null {
  try {
    const parsed = JSON.parse(String(data)) as ServerReply;

    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Forwards fragment invalidations queued by this process to the bot web
 * server's internal pubsub endpoint (loopback WebSocket, bot-key NIP-98
 * scoped to that path only). Best-effort: resolves false when the bot is
 * unreachable or rejects the publish; never throws.
 */
export async function flushPendingFragmentInvalidations(
  props: FlushPendingFragmentInvalidationsProps,
): Promise<boolean> {
  const keys = drainPendingFragmentInvalidationKeys();

  if (keys.length === 0) {
    return true;
  }

  const botKeyHex = props.botKeyHex.trim();

  if (!botKeyHex) {
    return false;
  }

  let secretKey: Uint8Array;

  try {
    secretKey = hexToBytes(botKeyHex);
  } catch {
    return false;
  }

  const port = resolvePort();
  const url = `http://127.0.0.1:${port}${INTERNAL_PUBSUB_PATH}`;

  const signed = finalizeEvent(
    {
      kind: 27235,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['url', url],
        ['method', 'GET'],
      ],
      content: '',
    },
    secretKey,
  );

  const authorization = `Nostr ${Buffer.from(JSON.stringify(signed)).toString('base64')}`;
  const authRequestId = crypto.randomUUID();
  const publishRequestId = crypto.randomUUID();

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let stage: 'auth' | 'publish' = 'auth';
    let ws: WebSocket;

    const finish = (ok: boolean) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);

      try {
        ws.close();
      } catch {
        // Already closed.
      }

      if (!ok) {
        debug('[internal-pubsub] flush failed; dropping invalidations');
      }

      resolve(ok);
    };

    const timer = setTimeout(() => finish(false), props.timeoutMs);

    try {
      ws = new WebSocket(`ws://127.0.0.1:${port}${INTERNAL_PUBSUB_PATH}`);
    } catch {
      finish(false);

      return;
    }

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          type: 'authenticate',
          requestId: authRequestId,
          authorization,
        }),
      );
    });

    ws.addEventListener('message', (event) => {
      const reply = parseServerReply(event.data);

      if (!reply) {
        return;
      }

      if (stage === 'auth' && reply.requestId === authRequestId) {
        if (reply.type !== 'done') {
          finish(false);

          return;
        }

        stage = 'publish';

        ws.send(
          JSON.stringify({
            type: 'publish_fragment_invalidations',
            requestId: publishRequestId,
            keys,
          }),
        );

        return;
      }

      if (stage === 'publish' && reply.requestId === publishRequestId) {
        finish(reply.type === 'done');
      }
    });

    ws.addEventListener('error', () => finish(false));
    ws.addEventListener('close', () => finish(false));
  });
}
