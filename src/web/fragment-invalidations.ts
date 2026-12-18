import { log } from '@src/logger';

const listeners = new Set<(key: string) => void>();

/** Loopback WebSocket path where local processes publish invalidations. */
export const INTERNAL_PUBSUB_PATH = '/internal/pubsub';

const MAX_PENDING_REMOTE_KEYS = 1024;

let hubIsServer = false;
const pendingRemoteKeys = new Set<string>();

/**
 * Marks this process as the bot web server. Publishers in the server process
 * dispatch in-memory only; publishers in other processes (e.g. the agent
 * CLI) additionally queue keys for the internal pubsub bridge.
 */
export function markFragmentHubAsServer(): void {
  hubIsServer = true;
}

export function watchFragmentInvalidations(
  listener: (key: string) => void,
): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

/** Emit only after the source data has committed. */
export function publishFragmentInvalidation(key: string): void {
  for (const listener of listeners) {
    try {
      listener(key);
    } catch (error) {
      log.warn(`Could not deliver fragment invalidation: ${String(error)}`);
    }
  }

  if (!hubIsServer) {
    if (pendingRemoteKeys.size >= MAX_PENDING_REMOTE_KEYS) {
      pendingRemoteKeys.clear();
    }

    pendingRemoteKeys.add(key);
  }
}

/** Returns and clears queued keys for forwarding to the bot web server. */
export function drainPendingFragmentInvalidationKeys(): string[] {
  const keys = [...pendingRemoteKeys];

  pendingRemoteKeys.clear();

  return keys;
}
