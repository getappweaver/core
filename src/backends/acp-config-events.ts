import { log } from '@src/logger';

const listeners = new Set<(sessionId: string) => void>();

/** Subscribe to model, thought-level, and mode changes of live ACP sessions. */
export function watchAcpSessionConfig(
  listener: (sessionId: string) => void,
): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export function publishAcpSessionConfigChange(sessionId: string): void {
  for (const listener of listeners) {
    try {
      listener(sessionId);
    } catch (error) {
      log.warn(`Could not deliver ACP config change: ${String(error)}`);
    }
  }
}
