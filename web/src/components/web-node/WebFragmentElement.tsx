import type { Accessor, JSX } from 'solid-js';
import {
  createContext,
  createEffect,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  useContext,
} from 'solid-js';
import { createStore, produce, unwrap } from 'solid-js/store';

import type { WebElementNode, WebNode } from '@src/web/ui-schema';

import { readWebFragment } from '../../utils';

import { WebButton } from '../WebButton';

import { WebRevealContext } from './contexts';
import {
  watchLocalWebFragmentRefresh,
  watchWebFragmentRefresh,
} from './fragment-refresh';
import { reconcileWebNodeArray } from './reconcile';

export const WebFragmentAutoLoadContext = createContext<Accessor<boolean>>();
export const WebFragmentPagesContext = createContext<{
  get: (id: string) => WebNode[] | undefined;
  save: (id: string, nodes: WebNode[]) => void;
}>();

export function createWebFragmentPage() {
  const [page, setPage] = createStore<{ nodes?: WebNode[] }>({});

  return {
    get: () => page.nodes,
    save: (nodes: WebNode[]) =>
      setPage(
        produce((draft) => {
          if (draft.nodes === undefined) {
            draft.nodes = nodes;
          } else {
            reconcileWebNodeArray(draft.nodes, nodes);
          }
        }),
      ),
  };
}

type WebFragmentElementProps = {
  element: WebElementNode;
  renderChild: (node: WebNode) => JSX.Element;
};

function FragmentPage(props: {
  id: string;
  element: WebElementNode;
  renderChild: WebFragmentElementProps['renderChild'];
}) {
  const cachedPages = useContext(WebFragmentPagesContext);
  const autoLoad = useContext(WebFragmentAutoLoadContext);
  const reveal = useContext(WebRevealContext);
  const local = createWebFragmentPage();
  const initial = props.element.children;
  const localRefresh = () => props.element.props?.fragmentRefreshLocal === true;

  const pages = initial === undefined ? cachedPages : undefined;

  if (initial !== undefined) {
    local.save(structuredClone(unwrap(initial)));
  }

  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal('');
  const nodes = () => pages?.get(props.id) ?? local.get();
  const refreshKey = () => props.element.props?.fragmentRefreshKey;
  const canAutoLoad = () => autoLoad?.() ?? true;
  const variant = () => props.element.props?.fragmentVariant;

  const sourceId = () => {
    const alternate = variant();

    return alternate && reveal?.isRevealed(alternate.revealId)
      ? alternate.fragmentId
      : props.id;
  };

  const cancelVariant = () => {
    const alternate = variant();

    if (alternate) {
      reveal?.hideReveal(alternate.revealId);
    }
  };

  const CancelVariantLoad = () => (
    <Show when={sourceId() !== props.id && (loading() || error())}>
      <WebButton
        type="button"
        class="web-button web-button--link"
        onClick={(event) => {
          event.stopPropagation();
          cancelVariant();
        }}
      >
        Cancel
      </WebButton>
    </Show>
  );

  let refreshQueued = false;
  let request: AbortController | undefined;
  let refreshCallbacks: Array<() => void> = [];

  async function load(refresh = false) {
    if (request) {
      refreshQueued ||= refresh;

      return;
    }

    if (!refresh && nodes() !== undefined) {
      return;
    }

    const id = sourceId();
    const callbacks = refreshCallbacks;
    refreshCallbacks = [];
    const controller = new AbortController();
    request = controller;
    setLoading(true);
    setError('');

    try {
      const page = await readWebFragment(id, controller.signal);
      const nextNodes = page.nodes;

      if (variant()) {
        // Keep the same row identities even when the server's page boundaries change.
        const seen = new Set([id]);
        let tail = nextNodes.at(-1);

        while (
          tail?.type === 'element' &&
          tail.tag === 'fragment' &&
          tail.props?.fragmentContinuation
        ) {
          if (controller.signal.aborted || id !== sourceId()) {
            return;
          }

          const nextId = tail.props.fragmentId;

          if (!nextId || seen.has(nextId)) {
            throw new Error('Could not load the next section');
          }

          seen.add(nextId);
          const next = await readWebFragment(nextId, controller.signal);
          nextNodes.pop();
          nextNodes.push(...next.nodes);
          tail = nextNodes.at(-1);
        }
      }

      if (!controller.signal.aborted && id === sourceId()) {
        if (pages) {
          pages.save(props.id, nextNodes);
        } else {
          local.save(nextNodes);
        }

        if (callbacks.length > 0) {
          queueMicrotask(() => {
            if (!controller.signal.aborted) {
              callbacks.forEach((callback) => callback());
            }
          });
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted && id === sourceId()) {
        setError(
          failure instanceof Error
            ? failure.message
            : 'Could not load this section',
        );
      }
    } finally {
      request = undefined;

      if (!controller.signal.aborted) {
        setLoading(false);

        if (refreshQueued) {
          refreshQueued = false;
          void load(true);
        }
      }
    }
  }

  createEffect(
    on(
      () =>
        [
          canAutoLoad(),
          props.element.props?.fragmentAutoLoad,
          sourceId(),
        ] as const,
      ([allowed, auto, source], previous) => {
        if (allowed && auto) {
          void load(
            source !== props.id ||
              (previous !== undefined && previous[2] !== source),
          );
        }
      },
    ),
  );

  createEffect(
    on([refreshKey, localRefresh], ([key, isLocal]) => {
      if (!key) {
        return;
      }

      const watch = isLocal
        ? watchLocalWebFragmentRefresh
        : watchWebFragmentRefresh;

      onCleanup(
        watch(key, (afterRefresh) => {
          const alternate = variant();
          const auto = props.element.props?.fragmentAutoLoad === true;

          if (
            (auto && !canAutoLoad()) ||
            (!auto && nodes() === undefined && !request)
          ) {
            return false;
          }

          if (afterRefresh) {
            refreshCallbacks.push(afterRefresh);
          }

          if (alternate && sourceId() !== props.id) {
            cancelVariant();
          } else {
            void load(true);
          }

          return true;
        }),
      );
    }),
  );

  onMount(() => {
    // An unmounted tree branch may have missed an invalidation while cached.
    if (
      initial === undefined &&
      refreshKey() &&
      nodes() !== undefined &&
      sourceId() === props.id &&
      canAutoLoad()
    ) {
      void load(true);
    }
  });

  onCleanup(() => {
    request?.abort();

    cancelVariant();
  });

  return (
    <>
      <CancelVariantLoad />
      <Show
        when={nodes()}
        fallback={
          <Show
            when={!loading()}
            fallback={
              <span role="status" class="web-tree-item-loading">
                {props.element.props?.lazyLoadingLabel ?? 'Loading…'}
              </span>
            }
          >
            <Show when={error()}>
              {(message) => <span role="status">{message()}</span>}
            </Show>
            <Show when={error() || !props.element.props?.fragmentAutoLoadOnly}>
              <WebButton
                type="button"
                class="web-button web-button--link"
                onClick={(event) => {
                  event.stopPropagation();
                  void load();
                }}
              >
                {error()
                  ? 'Retry'
                  : (props.element.props?.label ?? 'Load more')}
              </WebButton>
            </Show>
          </Show>
        }
      >
        {(page) => (
          <>
            <For each={page()}>{props.renderChild}</For>
            <Show when={error()}>
              {(message) => (
                <div>
                  <span role="status">{message()}</span>{' '}
                  <WebButton
                    type="button"
                    class="web-button web-button--link"
                    onClick={(event) => {
                      event.stopPropagation();
                      void load(true);
                    }}
                  >
                    Retry refresh
                  </WebButton>
                </div>
              )}
            </Show>
          </>
        )}
      </Show>
    </>
  );
}

export function WebFragmentElement(props: WebFragmentElementProps) {
  return (
    <Show keyed when={props.element.props?.fragmentId}>
      {(id) => (
        <FragmentPage
          id={id}
          element={props.element}
          renderChild={props.renderChild}
        />
      )}
    </Show>
  );
}
