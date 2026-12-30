import type { JSX } from 'solid-js';
import {
  createEffect,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';

import type { ResourceAddress } from '@src/capabilities/resource-view.v1';
import type {
  InboxNotification,
  NotificationInbox as Inbox,
} from '@src/web/notification-types';
import type { WebAction, WebNode, WebNodeRoot } from '@src/web/ui-schema';

import type {
  RunWebActionParams,
  WebEntityPendingState,
} from '../commands/types';
import { WebButton } from '../components/WebButton';
import { WebNodeShadowRoot } from '../components/WebNodeShadowRoot';

type LoadNotificationAddressProps = {
  address: ResourceAddress;
  title: string;
  onResult: (root: WebNodeRoot) => void;
  onError: (message: string) => void;
};

type NotificationInboxProps = {
  inbox: Inbox;
  currentSessionId: string | null;
  currentUserPubkey: string | null;
  dockAvailable: boolean;
  isWebUiBusy: (sourceId: string) => boolean;
  getWebEntityPending: (
    sourceId: string,
    entityKey: string,
  ) => WebEntityPendingState;
  onClose: () => void;
  onDismiss: (id: string) => void;
  onLoadAddress: (props: LoadNotificationAddressProps) => void;
  onRunAction: (action: WebAction, params?: RunWebActionParams) => void;
};

type SetItemInSetProps = {
  setter: (fn: (prev: Set<string>) => Set<string>) => void;
  id: string;
  present: boolean;
};

type SetItemInMapProps<T> = {
  setter: (fn: (prev: Map<string, T>) => Map<string, T>) => void;
  id: string;
  value: T | null;
};

type RunInlineActionProps = {
  item: InboxNotification;
  action: WebAction;
  params: RunWebActionParams | undefined;
};

function renderFormattedBody(text: string): JSX.Element {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);

  return (
    <For each={parts}>
      {(part) =>
        part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
          <strong>{part.slice(2, -2)}</strong>
        ) : (
          part
        )
      }
    </For>
  );
}

function sessionIdFromResumeAction(
  action: WebAction | undefined,
): string | null {
  if (
    !action ||
    action.type !== 'command' ||
    action.command !== 'session' ||
    action.subcommand !== 'resume'
  ) {
    return null;
  }

  const raw = action.arguments?.session_id;

  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null;
}

function isResumeCurrentSessionAction(
  action: WebAction | undefined,
  currentSessionId: string | null,
): boolean {
  if (!currentSessionId) {
    return false;
  }

  return sessionIdFromResumeAction(action) === currentSessionId;
}

function notificationSessionId(
  item: InboxNotification,
  loadedRoot: WebNodeRoot | null,
): string | null {
  for (const entry of item.actions ?? []) {
    const id = sessionIdFromResumeAction(entry.action);

    if (id) {
      return id;
    }
  }

  if (!loadedRoot) {
    return null;
  }

  const stack: WebNode[] = [loadedRoot.tree];

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current || current.type !== 'element') {
      continue;
    }

    if (current.tag === 'button') {
      const id = sessionIdFromResumeAction(current.props?.action);

      if (id) {
        return id;
      }
    }

    if (current.summary) {
      stack.push(current.summary);
    }

    if (current.children) {
      stack.push(...current.children);
    }
  }

  return null;
}

function filterResumeButtonsFromNode(
  node: WebNode,
  currentSessionId: string,
): WebNode | null {
  if (node.type !== 'element') {
    return node;
  }

  if (
    node.tag === 'button' &&
    isResumeCurrentSessionAction(node.props?.action, currentSessionId)
  ) {
    return null;
  }

  const nextSummary = node.summary
    ? filterResumeButtonsFromNode(node.summary, currentSessionId)
    : undefined;

  const nextChildren = node.children
    ? node.children
        .map((child) => filterResumeButtonsFromNode(child, currentSessionId))
        .filter((child): child is WebNode => child !== null)
    : undefined;

  return {
    ...node,
    ...(node.summary !== undefined
      ? { summary: nextSummary ?? undefined }
      : {}),
    ...(node.children !== undefined ? { children: nextChildren } : {}),
  };
}

function omitCurrentSessionResumeButtons(
  root: WebNodeRoot,
  currentSessionId: string | null,
): WebNodeRoot {
  if (!currentSessionId) {
    return root;
  }

  const filteredTree = filterResumeButtonsFromNode(root.tree, currentSessionId);

  return filteredTree ? { ...root, tree: filteredTree } : root;
}

function collectWebNodeButtonLabels(node: WebNode): Set<string> {
  const labels = new Set<string>();
  const stack: WebNode[] = [node];

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current || current.type !== 'element') {
      continue;
    }

    if (current.tag === 'button' && current.props?.label) {
      labels.add(current.props.label.trim().toLowerCase());
    }

    if (current.summary) {
      stack.push(current.summary);
    }

    if (current.children) {
      stack.push(...current.children);
    }
  }

  return labels;
}

function hasExpandableContent(item: InboxNotification): boolean {
  return Boolean(
    item.action ||
    (item.actions && item.actions.length > 0) ||
    item.dismissible,
  );
}

export function NotificationInbox(props: NotificationInboxProps) {
  let closeButton: HTMLButtonElement | undefined;
  const [expandedIds, setExpandedIds] = createSignal<Set<string>>(new Set());

  const [loadedViews, setLoadedViews] = createSignal<Map<string, WebNodeRoot>>(
    new Map(),
  );

  const [loadingIds, setLoadingIds] = createSignal<Set<string>>(new Set());

  const [loadErrors, setLoadErrors] = createSignal<Map<string, string>>(
    new Map(),
  );

  const [actionErrors, setActionErrors] = createSignal<Map<string, string>>(
    new Map(),
  );

  const [busyIds, setBusyIds] = createSignal<Set<string>>(new Set());

  onMount(() => {
    const previous = document.activeElement;
    closeButton?.focus();

    onCleanup(() => {
      if (
        document.activeElement === document.body &&
        previous instanceof HTMLElement
      ) {
        previous.focus();
      }
    });
  });

  createEffect(() => {
    const activeIds = new Set(props.inbox.items.map((item) => item.id));

    const pruneSet = (prev: Set<string>) => {
      let changed = false;

      for (const id of prev) {
        if (!activeIds.has(id)) {
          changed = true;
          break;
        }
      }

      if (!changed) {
        return prev;
      }

      const next = new Set<string>();

      for (const id of prev) {
        if (activeIds.has(id)) {
          next.add(id);
        }
      }

      return next;
    };

    const pruneMap = <T,>(prev: Map<string, T>) => {
      let changed = false;

      for (const id of prev.keys()) {
        if (!activeIds.has(id)) {
          changed = true;
          break;
        }
      }

      if (!changed) {
        return prev;
      }

      const next = new Map<string, T>();

      for (const [id, value] of prev) {
        if (activeIds.has(id)) {
          next.set(id, value);
        }
      }

      return next;
    };

    setExpandedIds(pruneSet);
    setLoadedViews(pruneMap);
    setLoadingIds(pruneSet);
    setLoadErrors(pruneMap);
    setActionErrors(pruneMap);
    setBusyIds(pruneSet);
  });

  function setItemInSet({ setter, id, present }: SetItemInSetProps): void {
    setter((prev) => {
      if (prev.has(id) === present) {
        return prev;
      }

      const next = new Set(prev);

      if (present) {
        next.add(id);
      } else {
        next.delete(id);
      }

      return next;
    });
  }

  function setItemInMap<T>({ setter, id, value }: SetItemInMapProps<T>): void {
    setter((prev) => {
      const next = new Map(prev);

      if (value === null) {
        next.delete(id);
      } else {
        next.set(id, value);
      }

      return next;
    });
  }

  function loadItemResource(item: InboxNotification): void {
    const resourceAction = item.action;

    if (!resourceAction || loadingIds().has(item.id)) {
      return;
    }

    setItemInSet({ setter: setLoadingIds, id: item.id, present: true });
    setItemInMap({ setter: setLoadErrors, id: item.id, value: null });

    props.onLoadAddress({
      address: resourceAction.address,
      title: item.title,
      onResult: (root) => {
        setItemInSet({ setter: setLoadingIds, id: item.id, present: false });
        setItemInMap({ setter: setLoadedViews, id: item.id, value: root });
      },
      onError: (message) => {
        setItemInSet({ setter: setLoadingIds, id: item.id, present: false });

        setItemInMap({
          setter: setLoadErrors,
          id: item.id,
          value: message || 'Could not load notification details.',
        });
      },
    });
  }

  function toggleExpanded(item: InboxNotification): void {
    if (!hasExpandableContent(item)) {
      return;
    }

    const willExpand = !expandedIds().has(item.id);
    setItemInSet({ setter: setExpandedIds, id: item.id, present: willExpand });

    if (
      willExpand &&
      item.action &&
      !loadedViews().has(item.id) &&
      !loadingIds().has(item.id)
    ) {
      loadItemResource(item);
    }
  }

  function runInlineAction({
    item,
    action,
    params,
  }: RunInlineActionProps): void {
    if (
      action.type === 'command' &&
      (action.surface === 'timeline' || action.surface === 'dock')
    ) {
      props.onClose();
      props.onRunAction(action, params);

      return;
    }

    const sourceId = `notification-inbox:${item.id}`;

    if (action.type === 'command') {
      const inlineAction: WebAction =
        action.surface === 'modal' ? { ...action, surface: undefined } : action;

      setItemInSet({ setter: setBusyIds, id: item.id, present: true });
      setItemInMap({ setter: setActionErrors, id: item.id, value: null });

      props.onRunAction(inlineAction, {
        ...params,
        webCommandSourceId: sourceId,
        uiExecutionPolicy: {
          ...params?.uiExecutionPolicy,
          recordInTimeline: false,
          suppressSystemMessage: true,
        },
        onCommandSettled: (error) => {
          params?.onCommandSettled?.(error);
          setItemInSet({ setter: setBusyIds, id: item.id, present: false });

          if (error) {
            setItemInMap({
              setter: setActionErrors,
              id: item.id,
              value: error,
            });
          }
        },
      });

      return;
    }

    props.onRunAction(action, {
      ...params,
      webCommandSourceId: sourceId,
      uiExecutionPolicy: {
        ...params?.uiExecutionPolicy,
        recordInTimeline: false,
        suppressSystemMessage: true,
      },
    });
  }

  return (
    <div
      class="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          props.onClose();
        }
      }}
    >
      <section
        class="modal notification-inbox"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notification-inbox-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            props.onClose();
          }
        }}
      >
        <header class="modal-header">
          <h2 class="modal-title" id="notification-inbox-title">
            Notifications
          </h2>
          <WebButton
            ref={(element) => {
              closeButton = element;
            }}
            type="button"
            class="close-btn"
            aria-label="Close"
            onClick={props.onClose}
          >
            ✕
          </WebButton>
        </header>
        <div class="modal-body">
          <div class="notification-inbox-tree" role="tree">
            <For each={props.inbox.items} fallback={<p>No notifications.</p>}>
              {(item) => {
                const expandable = () => hasExpandableContent(item);
                const expanded = () => expandedIds().has(item.id);
                const loadedRoot = () => loadedViews().get(item.id) ?? null;

                const isCurrentSession = () =>
                  Boolean(
                    props.currentSessionId &&
                    notificationSessionId(item, loadedRoot()) ===
                      props.currentSessionId,
                  );

                const displayRoot = () => {
                  const root = loadedRoot();

                  return root
                    ? omitCurrentSessionResumeButtons(
                        root,
                        props.currentSessionId,
                      )
                    : null;
                };

                const isLoading = () => loadingIds().has(item.id);
                const loadError = () => loadErrors().get(item.id) ?? null;
                const actionError = () => actionErrors().get(item.id) ?? null;
                const sourceId = `notification-inbox:${item.id}`;

                const isBusy = () =>
                  busyIds().has(item.id) || props.isWebUiBusy(sourceId);

                const remainingActions = () => {
                  const actions = (item.actions ?? []).filter(
                    ({ action }) =>
                      !isResumeCurrentSessionAction(
                        action,
                        props.currentSessionId,
                      ),
                  );

                  if (actions.length === 0) {
                    return [];
                  }

                  const root = displayRoot();

                  if (!root) {
                    return actions;
                  }

                  const renderedLabels = collectWebNodeButtonLabels(root.tree);

                  return actions.filter(
                    ({ label }) =>
                      !renderedLabels.has(label.trim().toLowerCase()),
                  );
                };

                return (
                  <article
                    class="notification-inbox-row"
                    classList={{
                      'is-expanded': expanded(),
                      'notification-inbox-row--current-session':
                        isCurrentSession(),
                    }}
                    role="treeitem"
                    aria-expanded={expandable() ? expanded() : undefined}
                  >
                    <div
                      class="notification-inbox-summary"
                      classList={{ 'is-expandable': expandable() }}
                      onClick={() => toggleExpanded(item)}
                    >
                      <Show
                        when={expandable()}
                        fallback={
                          <span
                            class="notification-inbox-chevron-spacer"
                            aria-hidden="true"
                          />
                        }
                      >
                        <button
                          type="button"
                          class="notification-inbox-chevron"
                          aria-label={expanded() ? 'Collapse' : 'Expand'}
                          aria-expanded={expanded()}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleExpanded(item);
                          }}
                        >
                          {expanded() ? '▾' : '▸'}
                        </button>
                      </Show>
                      <div class="notification-inbox-summary-content">
                        <div class="notification-inbox-header-line">
                          <strong class="notification-inbox-title">
                            {item.title}
                          </strong>
                          <span class="notification-inbox-meta">
                            <Show when={isCurrentSession()}>
                              <span class="notification-inbox-current-tag">
                                this session
                              </span>
                            </Show>
                            <small class="notification-inbox-source">
                              {item.source}
                            </small>
                          </span>
                        </div>
                        <Show when={item.body}>
                          {(body) => (
                            <div class="notification-inbox-body">
                              {renderFormattedBody(body())}
                            </div>
                          )}
                        </Show>
                      </div>
                    </div>

                    <Show when={expanded()}>
                      <div class="notification-inbox-children">
                        <Show when={isLoading()}>
                          <div class="notification-inbox-status" role="status">
                            Loading…
                          </div>
                        </Show>

                        <Show when={loadError()}>
                          {(message) => (
                            <div class="notification-inbox-error" role="alert">
                              <span>{message()}</span>{' '}
                              <WebButton
                                type="button"
                                class="web-button web-button--link"
                                onClick={() => loadItemResource(item)}
                              >
                                Retry
                              </WebButton>
                            </div>
                          )}
                        </Show>

                        <Show when={displayRoot()}>
                          {(root) => (
                            <div class="notification-inbox-detail">
                              <WebNodeShadowRoot
                                root={root()}
                                renderSurface="modal"
                                currentUserPubkey={props.currentUserPubkey}
                                dockAvailable={props.dockAvailable}
                                busy={isBusy()}
                                getEntityPending={(entityKey) =>
                                  props.getWebEntityPending(sourceId, entityKey)
                                }
                                onReplaceRoot={(nextRoot) =>
                                  setItemInMap({
                                    setter: setLoadedViews,
                                    id: item.id,
                                    value: nextRoot,
                                  })
                                }
                                onRunAction={(action, actionParams) =>
                                  runInlineAction({
                                    item,
                                    action,
                                    params: actionParams,
                                  })
                                }
                              />
                            </div>
                          )}
                        </Show>

                        <Show when={actionError()}>
                          {(message) => (
                            <div class="notification-inbox-error" role="alert">
                              {message()}
                            </div>
                          )}
                        </Show>

                        <Show
                          when={
                            remainingActions().length > 0 || item.dismissible
                          }
                        >
                          <div class="notification-inbox-actions">
                            <For each={remainingActions()}>
                              {({ label, action }) => (
                                <WebButton
                                  type="button"
                                  class="web-button"
                                  disabled={isBusy()}
                                  onClick={() =>
                                    runInlineAction({
                                      item,
                                      action,
                                      params: undefined,
                                    })
                                  }
                                >
                                  {label}
                                </WebButton>
                              )}
                            </For>
                            <Show when={item.dismissible}>
                              <WebButton
                                type="button"
                                class="web-button"
                                disabled={isBusy()}
                                onClick={() => {
                                  closeButton?.focus();
                                  props.onDismiss(item.id);
                                }}
                              >
                                Dismiss
                              </WebButton>
                            </Show>
                          </div>
                        </Show>
                      </div>
                    </Show>
                  </article>
                );
              }}
            </For>
          </div>
          <Show when={props.inbox.count > props.inbox.items.length}>
            <p class="notification-inbox-overflow">
              Showing the latest {props.inbox.items.length} of{' '}
              {props.inbox.count}.
            </p>
          </Show>
        </div>
      </section>
    </div>
  );
}
