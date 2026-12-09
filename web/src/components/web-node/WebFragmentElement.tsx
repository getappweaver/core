import type { Accessor, JSX } from 'solid-js';
import {
  createContext,
  createEffect,
  createSignal,
  For,
  onCleanup,
  Show,
  useContext,
} from 'solid-js';

import type { WebElementNode, WebNode } from '@src/web/ui-schema';

import { readWebFragment } from '../../utils';

import { WebButton } from '../WebButton';

export const WebFragmentAutoLoadContext = createContext<Accessor<boolean>>();
export const WebFragmentPagesContext = createContext<{
  get: (id: string) => WebNode[] | undefined;
  save: (id: string, nodes: WebNode[]) => void;
}>();

type WebFragmentElementProps = {
  element: WebElementNode;
  renderChild: (node: WebNode) => JSX.Element;
};

function FragmentPage(props: {
  id: string;
  element: WebElementNode;
  renderChild: WebFragmentElementProps['renderChild'];
}) {
  const pages = useContext(WebFragmentPagesContext);
  const autoLoad = useContext(WebFragmentAutoLoadContext);
  const [local, setLocal] = createSignal<WebNode[] | undefined>();
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal('');
  const nodes = () => pages?.get(props.id) ?? local();
  let request: AbortController | undefined;

  async function load() {
    if (request || nodes()) {
      return;
    }

    const id = props.id;
    const controller = new AbortController();
    request = controller;
    setLoading(true);
    setError('');

    try {
      const page = await readWebFragment(id, controller.signal);

      if (!controller.signal.aborted) {
        if (pages) {
          pages.save(id, page.nodes);
        } else {
          setLocal(page.nodes);
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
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
      }
    }
  }

  createEffect(() => {
    if (
      props.element.props?.fragmentAutoLoad === true &&
      (autoLoad?.() ?? true)
    ) {
      void load();
    }
  });

  onCleanup(() => request?.abort());

  return (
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
          <WebButton
            type="button"
            class="web-button web-button--link"
            onClick={(event) => {
              event.stopPropagation();
              void load();
            }}
          >
            {error() ? 'Retry' : (props.element.props?.label ?? 'Load more')}
          </WebButton>
        </Show>
      }
    >
      {(page) => <For each={page()}>{props.renderChild}</For>}
    </Show>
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
