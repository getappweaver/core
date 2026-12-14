import { log } from '@src/logger';

const listeners = new Set<(key: string) => void>();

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
}
