import { createSignal } from 'solid-js';

type FragmentRefreshOptions = {
  afterRefresh: (() => void) | undefined;
  onApply: (() => void) | undefined;
  variantRevealId: string | undefined;
};

type RefreshListener = (options?: FragmentRefreshOptions) => boolean | void;
const listenersByKey = new Map<string, Set<RefreshListener>>();
const localListenersByKey = new Map<string, Set<RefreshListener>>();
const [keys, setKeys] = createSignal<string[]>([]);

export const webFragmentRefreshKeys = keys;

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
