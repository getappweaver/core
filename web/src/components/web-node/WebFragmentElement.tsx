import type { Accessor, JSX } from 'solid-js';
import {
  batch,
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
  type FragmentRefreshBatch,
  watchLocalWebFragmentRefresh,
  watchWebFragmentRefresh,
} from './fragment-refresh';
import { reconcileWebNodeArray } from './reconcile';

export const WebFragmentAutoLoadContext = createContext<Accessor<boolean>>();
export const WebFragmentPagesContext = createContext<{
  get: (id: string) => WebNode[] | undefined;
  save: (id: string, nodes: WebNode[]) => void;
  rekey: (previousId: string, nextId: string) => void;
}>();

// [fragment-update] Temporary diagnostics: inspect row identities without logging content.
function fragmentRowIds(nodes: readonly WebNode[]): string[] {
  const ids: string[] = [];
  const pending = [...nodes].reverse();

  while (pending.length > 0 && ids.length < 100) {
    const node = pending.pop();

    if (node?.type !== 'element') {
      continue;
    }

    if (node.tag === 'treeItem' && node.props?.id) {
      ids.push(node.props.id);
    }

    if (node.children) {
      pending.push(...[...node.children].reverse());
    }
  }

  return ids;
}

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
  const [pageId, setPageId] = createSignal(props.id);
  const nodes = () => pages?.get(pageId()) ?? local.get();
  let appliedSourceId = nodes() === undefined ? undefined : props.id;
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
    <Show
      when={
        sourceId() !== props.id &&
        (error() || (loading() && nodes() === undefined))
      }
    >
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
  let applyCallbacks: Array<() => void> = [];

  async function load(refresh = false, commitBatch?: FragmentRefreshBatch) {
    if (request) {
      refreshQueued ||= refresh;

      if (refresh) {
        console.debug('[fragment-update] refresh queued', {
          key: refreshKey(),
        });
      }

      return;
    }

    if (!refresh && nodes() !== undefined) {
      return;
    }

    const finishSlot = commitBatch?.register();
    let slotSettled = false;

    const settleSlot = (apply: (() => void) | null) => {
      if (slotSettled) {
        return;
      }

      slotSettled = true;
      finishSlot?.(apply);
    };

    const id = sourceId();
    const callbacks = refreshCallbacks;
    refreshCallbacks = [];
    const onApply = applyCallbacks;
    applyCallbacks = [];
    const controller = new AbortController();
    request = controller;
    // [fragment-update] Match the fragment suffix to the server trace.
    const trace = { key: refreshKey(), fragment: id.slice(-12), refresh };
    console.debug('[fragment-update] fetch started', trace);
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
            settleSlot(null);

            return;
          }

          const nextId = tail.props.fragmentId;

          if (!nextId || seen.has(nextId)) {
            throw new Error('Could not load the next section');
          }

          seen.add(nextId);

          console.debug('[fragment-update] fetching continuation', {
            ...trace,
            continuation: nextId.slice(-12),
          });

          const next = await readWebFragment(nextId, controller.signal);
          nextNodes.pop();
          nextNodes.push(...next.nodes);
          tail = nextNodes.at(-1);
        }
      }

      console.debug('[fragment-update] response decoded', {
        ...trace,
        nodes: nextNodes.length,
        rowIds: fragmentRowIds(nextNodes),
      });

      if (!controller.signal.aborted && id === sourceId()) {
        const commit = () => {
          if (controller.signal.aborted || id !== sourceId()) {
            return;
          }

          if (pages) {
            pages.save(props.id, nextNodes);
          } else {
            local.save(nextNodes);
          }

          appliedSourceId = id;
          onApply.forEach((callback) => callback());

          console.debug('[fragment-update] rows applied', {
            ...trace,
            rowIds: fragmentRowIds(nodes() ?? []),
          });

          if (callbacks.length > 0) {
            queueMicrotask(() => {
              if (!controller.signal.aborted) {
                callbacks.forEach((callback) => callback());
              }
            });
          }
        };

        if (finishSlot) {
          settleSlot(commit);
        } else {
          batch(commit);
        }
      } else {
        settleSlot(null);
      }
    } catch (failure) {
      settleSlot(null);

      console.debug('[fragment-update] fetch failed', {
        ...trace,
        aborted: controller.signal.aborted,
        errorType: failure instanceof Error ? failure.name : typeof failure,
      });

      if (!controller.signal.aborted && id === sourceId()) {
        setError(
          failure instanceof Error
            ? failure.message
            : 'Could not load this section',
        );
      }
    } finally {
      settleSlot(null);

      if (controller.signal.aborted || id !== sourceId()) {
        console.debug('[fragment-update] fetch superseded', {
          ...trace,
          aborted: controller.signal.aborted,
        });
      }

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
      () => props.id,
      (id, previous) => {
        batch(() => {
          if (previous !== undefined) {
            pages?.rekey(previous, id);
          }

          const seed = props.element.children;

          if (!pages && seed !== undefined) {
            appliedSourceId = id;
            local.save(structuredClone(unwrap(seed)));
          }

          setPageId(id);
        });
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      () =>
        [
          canAutoLoad(),
          props.element.props?.fragmentAutoLoad,
          sourceId(),
        ] as const,
      ([allowed, auto, source], previous) => {
        const sourceChanged =
          appliedSourceId !== undefined && appliedSourceId !== source;

        const sourceSwitched = previous !== undefined && previous[2] !== source;

        if (allowed && (auto || sourceChanged)) {
          void load(sourceChanged || sourceSwitched || source !== props.id);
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
        watch(key, (options) => {
          const alternate = variant();
          const auto = props.element.props?.fragmentAutoLoad === true;

          if (
            (auto && !canAutoLoad()) ||
            (!auto && nodes() === undefined && !request)
          ) {
            console.debug('[fragment-update] refresh declined', {
              key,
              auto,
              canAutoLoad: canAutoLoad(),
              loaded: nodes() !== undefined,
            });

            return false;
          }

          if (
            alternate &&
            reveal &&
            options?.variantRevealId === alternate.revealId
          ) {
            if (reveal.isRevealed(alternate.revealId)) {
              void load(true);
            } else {
              // Changing the reveal selects the reader and lets the autoload effect start it.
              reveal.reveal(alternate.revealId);
            }

            return true;
          }

          if (options?.afterRefresh) {
            refreshCallbacks.push(options.afterRefresh);
          }

          if (options?.onApply) {
            applyCallbacks.push(options.onApply);
          }

          if (alternate && sourceId() !== props.id) {
            cancelVariant();
          } else {
            void load(true, options?.commitBatch);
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
  const slot = () => {
    const id = props.element.props?.fragmentId;

    if (!id) {
      return undefined;
    }

    return props.element.renderKey ? `slot:${props.element.renderKey}` : id;
  };

  return (
    <Show keyed when={slot()}>
      {(slotKey) => (
        <FragmentPage
          id={props.element.props?.fragmentId ?? slotKey}
          element={props.element}
          renderChild={props.renderChild}
        />
      )}
    </Show>
  );
}
