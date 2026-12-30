import { batch, createSignal } from 'solid-js';

export type FragmentRefreshBatch = {
  register: () => (apply: (() => void) | null) => void;
};

export type FragmentRefreshOptions = {
  afterRefresh: (() => void) | undefined;
  onApply: (() => void) | undefined;
  variantRevealId: string | undefined;
  commitBatch?: FragmentRefreshBatch;
};

type RefreshListener = (options?: FragmentRefreshOptions) => boolean | void;
const listenersByKey = new Map<string, Set<RefreshListener>>();
const localListenersByKey = new Map<string, Set<RefreshListener>>();
const [keys, setKeys] = createSignal<string[]>([]);

export const webFragmentRefreshKeys = keys;

function createFragmentRefreshBatch(): FragmentRefreshBatch & {
  seal: () => void;
} {
  let pending = 0;
  let sealed = false;
  const applies: Array<() => void> = [];

  function flushIfReady(): void {
    if (!sealed || pending > 0 || applies.length === 0) {
      return;
    }

    const ready = applies.splice(0);

    batch(() => {
      for (const apply of ready) {
        apply();
      }
    });
  }

  return {
    register() {
      pending += 1;
      let settled = false;

      return (apply) => {
        if (settled) {
          return;
        }

        settled = true;

        if (apply) {
          applies.push(apply);
        }

        pending -= 1;
        flushIfReady();
      };
    },
    seal() {
      sealed = true;
      flushIfReady();
    },
  };
}

export function watchWebFragmentRefresh(
  key: string,
  listener: RefreshListener,
): () => void {
  let listeners = listenersByKey.get(key);

  if (!listeners) {
    listeners = new Set([listener]);
    listenersByKey.set(key, listeners);
    setKeys([...listenersByKey.keys()]);
  } else {
    listeners.add(listener);
  }

  const registered = listeners;

  return () => {
    registered.delete(listener);

    if (registered.size === 0 && listenersByKey.get(key) === registered) {
      listenersByKey.delete(key);
      setKeys([...listenersByKey.keys()]);
    }
  };
}

export function watchLocalWebFragmentRefresh(
  key: string,
  listener: RefreshListener,
): () => void {
  const listeners = localListenersByKey.get(key) ?? new Set<RefreshListener>();
  listeners.add(listener);
  localListenersByKey.set(key, listeners);

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) {
      localListenersByKey.delete(key);
    }
  };
}

export function refreshWebFragment(
  key: string,
  options?: FragmentRefreshOptions,
): boolean {
  let handled = false;

  for (const listener of [
    ...(listenersByKey.get(key) ?? []),
    ...(localListenersByKey.get(key) ?? []),
  ]) {
    if (listener(options) !== false) {
      handled = true;
    }
  }

  return handled;
}

export type RefreshWebFragmentsProps = {
  primaryKey: string | null;
  fallbackKey: string | null;
  extraKeys: readonly string[];
  primaryOptions: FragmentRefreshOptions | null;
};

/**
 * Refreshes one or more fragments in parallel and commits their store updates
 * inside a single SolidJS batch so related controls update on the same frame.
 */
export function refreshWebFragments({
  primaryKey,
  fallbackKey,
  extraKeys,
  primaryOptions,
}: RefreshWebFragmentsProps): {
  primaryAccepted: boolean;
  fallbackAccepted: boolean | null;
  extraAccepted: number;
} {
  const commitBatch = createFragmentRefreshBatch();
  const dispatched = new Set<string>();
  let primaryAccepted = false;
  let fallbackAccepted: boolean | null = null;
  let extraAccepted = 0;

  if (primaryKey) {
    dispatched.add(primaryKey);

    primaryAccepted = refreshWebFragment(primaryKey, {
      afterRefresh: primaryOptions?.afterRefresh,
      onApply: primaryOptions?.onApply,
      variantRevealId: primaryOptions?.variantRevealId,
      commitBatch,
    });

    if (!primaryAccepted && fallbackKey) {
      dispatched.add(fallbackKey);

      fallbackAccepted = refreshWebFragment(fallbackKey, {
        afterRefresh: primaryOptions?.afterRefresh,
        onApply: primaryOptions?.onApply,
        variantRevealId: primaryOptions?.variantRevealId,
        commitBatch,
      });
    }
  }

  for (const key of extraKeys) {
    if (!key || dispatched.has(key)) {
      continue;
    }

    dispatched.add(key);

    if (
      refreshWebFragment(key, {
        afterRefresh: undefined,
        onApply: undefined,
        variantRevealId: undefined,
        commitBatch,
      })
    ) {
      extraAccepted += 1;
    }
  }

  commitBatch.seal();

  return { primaryAccepted, fallbackAccepted, extraAccepted };
}

const queuedRefreshKeys: string[] = [];
let queuedRefreshTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Coalesces bursts of server-pushed invalidation keys arriving within the same
 * tick so related fragments fetch in parallel and commit in one batch.
 */
export function queueWebFragmentRefresh(key: string): void {
  if (!queuedRefreshKeys.includes(key)) {
    queuedRefreshKeys.push(key);
  }

  if (queuedRefreshTimer !== null) {
    return;
  }

  queuedRefreshTimer = setTimeout(() => {
    queuedRefreshTimer = null;
    const keysToRefresh = queuedRefreshKeys.splice(0);

    if (keysToRefresh.length === 1) {
      refreshWebFragment(keysToRefresh[0]!);

      return;
    }

    if (keysToRefresh.length > 1) {
      refreshWebFragments({
        primaryKey: null,
        fallbackKey: null,
        extraKeys: keysToRefresh,
        primaryOptions: null,
      });
    }
  }, 0);
}
