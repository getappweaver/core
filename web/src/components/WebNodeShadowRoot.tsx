// ---------------------------------------------------------------------------
// web/src/components/WebNodeShadowRoot.tsx — Shadow DOM island for WebNodeRoot
// ---------------------------------------------------------------------------

import hljsGithubDarkCss from 'highlight.js/styles/github-dark.css?raw';
import type { JSX } from 'solid-js';
import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
} from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { render } from 'solid-js/web';

import type { WebAction, WebNodeRoot, WebStyleSheet } from '@src/web/ui-schema';

import type {
  RunWebActionParams,
  WebEntityPendingState,
} from '../commands/types';
import baseWebUiCss from '../webview/base-web-ui.css?raw';
import webOverflowPanelCss from '../webview/web-overflow-panel.css?raw';

import diffPatchCss from './diff-patch.css?raw';
import {
  isNodeVisibleOnSurface,
  TreeWidgetBulkExpandContext,
  type TreeBulkExpandState,
  WebFileSuggestionInputContext,
  type WebFileSuggestionInputHandler,
  type WebRevealFormInput,
  WebRootUpdateEpochContext,
} from './web-node/contexts';
import { watchWebFragmentRefresh } from './web-node/fragment-refresh';
import { applyOptimisticMutationsToRoot } from './web-node/optimistic';
import { reconcileWebNodeRoot } from './web-node/reconcile';
import { focusAndScrollWebElement } from './web-node/speech';
import { setTreeItemsExpanded } from './web-node/tree-state';
import { WebShadowUiBusyContext } from './web-shadow-ui-busy-context';
import {
  getTreeItemExpandedStateForScope,
  TreeItemExpandedStateContext,
  TreeTimeFilterStateContext,
  WebNodeRenderer,
  WebRevealContext,
  WebCurrentUserPubkeyContext,
  WebDockAvailableContext,
  WebToggleContext,
  runLocalWebAction,
  type WebRevealContextValue,
  WebRenderMetaContext,
  WebRenderSurfaceContext,
  WebTreeHeaderElCallbackContext,
  WebTreeToolbarRegisterContext,
  type WebTreeToolbarRegistration,
  WebPendingEntityContext,
  type TreeTimeFilterState,
  type TreeTimeRange,
} from './WebNodeRenderer';

type WebNodeShadowRootProps = {
  root: WebNodeRoot;
  stateScopeId?: string;
  renderSurface?: 'dock' | 'modal' | 'timeline';
  dockAvailable?: boolean;
  busy?: boolean;
  getEntityPending?: (entityKey: string) => WebEntityPendingState;
  /** When set, root-level `tree` UI registers handlers so the host can render toolbar in light DOM. */
  onWebTreeToolbarChange?: (
    registration: WebTreeToolbarRegistration | null,
  ) => void;
  /** Root `tree` reports its `.web-tree-header` for timeline scroll / sticky duplicate controls. */
  onWebTreeHeaderEl?: (el: HTMLElement | null) => void;
  speechSentences?: string[];
  activeSpeechSentenceIndex?: number | null;
  onSpeechSentenceClick?: ((index: number) => void) | null;
  onReplaceRoot?: (root: WebNodeRoot) => void;
  currentUserPubkey?: string | null;
  onError?: (message: string) => void;
  promptRequestId?: string;
  onRunAction?: (action: WebAction, params?: RunWebActionParams) => void;
  onFileSuggestionInput?: WebFileSuggestionInputHandler;
};

const BASE_STYLE_TEXT = `${baseWebUiCss}\n${webOverflowPanelCss}\n${diffPatchCss}\n${hljsGithubDarkCss}`;

type ShadowMountContext = {
  shadow: ShadowRoot;
  mount: HTMLDivElement;
};

type SyncPayloadStylesheetsProps = {
  shadow: ShadowRoot;
  mount: HTMLElement;
  stylesheets: WebStyleSheet[] | undefined;
};

function syncPayloadStylesheets(props: SyncPayloadStylesheetsProps): void {
  const { shadow, mount, stylesheets } = props;
  const desired = new Map<string, string>();

  for (const sheet of stylesheets ?? []) {
    desired.set(sheet.id, sheet.cssText);
  }

  for (const el of [...shadow.querySelectorAll('style[data-web-sheet]')]) {
    const id = el.getAttribute('data-web-sheet');

    if (!id || !desired.has(id)) {
      el.remove();
    }
  }

  for (const [id, cssText] of desired) {
    const existing = [...shadow.querySelectorAll('style[data-web-sheet]')].find(
      (e) => e.getAttribute('data-web-sheet') === id,
    );

    if (existing) {
      if (existing.textContent !== cssText) {
        existing.textContent = cssText;
      }
    } else {
      const style = document.createElement('style');
      style.setAttribute('data-web-sheet', id);
      style.textContent = cssText;
      shadow.insertBefore(style, mount);
    }
  }
}

export function WebNodeShadowRoot(props: WebNodeShadowRootProps): JSX.Element {
  let hostEl: HTMLDivElement | undefined;
  const [ctx, setCtx] = createSignal<ShadowMountContext | null>(null);
  const [currentRoot, setCurrentRoot] = createStore<WebNodeRoot>(props.root);
  const [rootUpdateEpoch, setRootUpdateEpoch] = createSignal(0);
  const speechSentences = createMemo(() => props.speechSentences);

  const activeSpeechSentenceIndex = createMemo(
    () => props.activeSpeechSentenceIndex,
  );

  const onSpeechSentenceClick = createMemo(() => props.onSpeechSentenceClick);

  const treeItemExpandedById = getTreeItemExpandedStateForScope(
    props.stateScopeId,
  );

  const [locateNotice, setLocateNotice] = createSignal('');
  let lastLocatedId: string | null = null;
  let locateJob: AbortController | undefined;
  let locateNoticeTimer: ReturnType<typeof setTimeout> | undefined;

  onCleanup(() => {
    locateJob?.abort();
    clearTimeout(locateNoticeTimer);
  });

  function locateTarget(
    action: Extract<WebAction, { type: 'locate' }>,
    expandTreeItems: RunWebActionParams['expandTreeItems'],
  ): void {
    locateJob?.abort();
    clearTimeout(locateNoticeTimer);
    setLocateNotice('');

    const previous = action.targets.findIndex(({ id }) => id === lastLocatedId);
    const target = action.targets[(previous + 1) % action.targets.length];

    if (!target) {
      return;
    }

    lastLocatedId = target.id;

    function reportUnavailable(): void {
      setLocateNotice(target!.unavailableMessage);
      locateNoticeTimer = setTimeout(() => setLocateNotice(''), 4500);
    }

    if (!target.visibleInView) {
      reportUnavailable();

      return;
    }

    for (const id of target.expandTreeItemIds) {
      treeItemExpandedById.set(id, true);
    }

    expandTreeItems?.(target.expandTreeItemIds);

    const job = new AbortController();
    locateJob = job;
    const deadline = performance.now() + 2500;
    const selector = `[data-web-target="${CSS.escape(target.id)}"]`;

    function findTarget(): void {
      if (job.signal.aborted) {
        return;
      }

      const row = ctx()?.shadow.querySelector<HTMLElement>(selector);

      if (row && row.getClientRects().length > 0) {
        focusAndScrollWebElement(row);
      } else if (performance.now() < deadline) {
        requestAnimationFrame(findTarget);
      } else {
        reportUnavailable();
      }
    }

    requestAnimationFrame(findTarget);
  }

  const [widgetBulkExpand, setWidgetBulkExpand] =
    createSignal<TreeBulkExpandState>({ epoch: 0, expanded: true });

  const rootToolbarId = Symbol('root-toolbar');

  const [treeToolbars, setTreeToolbars] = createSignal(
    new Map<symbol, WebTreeToolbarRegistration>(),
  );

  function registerTreeToolbar(
    registration: WebTreeToolbarRegistration | null,
    treeId: symbol,
  ): void {
    setTreeToolbars((previous) => {
      const next = new Map(previous);

      if (registration) {
        next.set(treeId, registration);
      } else {
        next.delete(treeId);
      }

      return next;
    });
  }

  function setWidgetTreesExpanded(expanded: boolean): void {
    setTreeItemsExpanded({
      node: currentRoot.tree,
      expandedById: treeItemExpandedById,
      expanded,
    });

    setWidgetBulkExpand((previous) => ({
      epoch: previous.epoch + 1,
      expanded,
    }));
  }

  createEffect(() => {
    const registrations = [...treeToolbars().values()];
    const primary = treeToolbars().get(rootToolbarId) ?? registrations.at(-1);

    props.onWebTreeToolbarChange?.(
      primary
        ? {
            ...primary,
            showTreeControls: registrations.some(
              (tree) => tree.showTreeControls,
            ),
            collapseAll: () => setWidgetTreesExpanded(false),
            expandAll: () => setWidgetTreesExpanded(true),
          }
        : null,
    );
  });

  onCleanup(() => props.onWebTreeToolbarChange?.(null));

  const [revealedIds, setRevealedIds] = createSignal<Set<string>>(new Set());

  const [revealedForm, setRevealedForm] = createSignal<{
    id: string;
    root: WebNodeRoot;
    input: WebRevealFormInput;
  }>();

  const [activeToggleKeys, setActiveToggleKeys] = createSignal<Set<string>>(
    new Set(),
  );

  const initializedTimeFilterGroups = new Set<string>();
  const initialTimeRangesByGroup = new Map<string, TreeTimeRange[]>();

  function sortedTimeRanges(ranges: TreeTimeRange[]): TreeTimeRange[] {
    return ranges
      .map((range) => ({ ...range }))
      .sort((left, right) => right.since - left.since);
  }

  function initializeTimeFilterGroups(root: WebNodeRoot): void {
    for (const [group, ranges] of Object.entries(
      root.initialTreeTimeRanges ?? {},
    )) {
      if (initializedTimeFilterGroups.has(group)) {
        continue;
      }

      initializedTimeFilterGroups.add(group);

      if (ranges.length > 0) {
        initialTimeRangesByGroup.set(group, sortedTimeRanges(ranges));
      }
    }
  }

  initializeTimeFilterGroups(props.root);

  for (const [group, ranges] of Object.entries(
    props.root.selectedTreeTimeRanges ?? {},
  )) {
    initializedTimeFilterGroups.add(group);

    if (ranges.length > 0) {
      initialTimeRangesByGroup.set(group, sortedTimeRanges(ranges));
    } else {
      initialTimeRangesByGroup.delete(group);
    }
  }

  const [timeRangesByGroup, setTimeRangesByGroup] = createSignal(
    initialTimeRangesByGroup,
  );

  const timeFilterState: TreeTimeFilterState = {
    ranges: (group) => timeRangesByGroup().get(group) ?? [],
    isActive: (group, key) =>
      (timeRangesByGroup().get(group) ?? []).some((range) => range.key === key),
    toggle: (group, range) => {
      initializedTimeFilterGroups.add(group);

      setTimeRangesByGroup((previous) => {
        const next = new Map(previous);
        const ranges = next.get(group) ?? [];
        const exists = ranges.some((entry) => entry.key === range.key);

        next.set(
          group,
          exists
            ? ranges.filter((entry) => entry.key !== range.key)
            : [...ranges, range].sort(
                (left, right) => right.since - left.since,
              ),
        );

        return next;
      });
    },
    setOnly: (group, range) => {
      initializedTimeFilterGroups.add(group);

      setTimeRangesByGroup((previous) => {
        const next = new Map(previous);
        next.set(group, [range]);

        return next;
      });
    },
    remove: (group, key) => {
      initializedTimeFilterGroups.add(group);

      setTimeRangesByGroup((previous) => {
        const next = new Map(previous);

        next.set(
          group,
          (next.get(group) ?? []).filter((range) => range.key !== key),
        );

        return next;
      });
    },
    clear: (group) => {
      initializedTimeFilterGroups.add(group);

      setTimeRangesByGroup((previous) => {
        const next = new Map(previous);
        next.delete(group);

        return next;
      });
    },
  };

  const revealContext: WebRevealContextValue = {
    isRevealed: (id) => revealedIds().has(id) || !!revealContext.formInput(id),
    formInput: (id) => {
      const active = revealedForm();

      return active?.id === id && active.root === props.root
        ? active.input
        : undefined;
    },
    reveal: (id, form) => {
      if (form) {
        setRevealedForm({ id, root: props.root, input: { ...form } });

        return;
      }

      setRevealedIds((prev) => {
        if (prev.has(id)) {
          return prev;
        }

        const next = new Set(prev);
        next.add(id);

        return next;
      });
    },
    hideReveal: (id) => {
      if (revealedForm()?.id === id) {
        setRevealedForm(undefined);
      }

      setRevealedIds((prev) => {
        if (!prev.has(id)) {
          return prev;
        }

        const next = new Set(prev);
        next.delete(id);

        return next;
      });
    },
    toggleReveal: (id) => {
      setRevealedIds((prev) => {
        const next = new Set(prev);

        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }

        return next;
      });
    },
  };

  const toggleContext = {
    isActive: (key: string) => activeToggleKeys().has(key),
    toggle: (key: string) => {
      setActiveToggleKeys((prev) => {
        const next = new Set(prev);

        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }

        return next;
      });
    },
  };

  const applyLocalOptimisticMutations: NonNullable<
    RunWebActionParams['applyOptimisticMutations']
  > = (mutations) => {
    setCurrentRoot(
      produce((root) => {
        applyOptimisticMutationsToRoot({ root, mutations });
      }),
    );
  };

  const refreshInterval = createMemo(() => props.root.autoRefreshMs);
  const refreshOnKey = createMemo(() => props.root.refreshOnKey);
  const refreshViewKey = createMemo(() => JSON.stringify(props.root.meta));

  const canRefreshRoot = createMemo(
    () => props.onRunAction !== undefined && props.onReplaceRoot !== undefined,
  );

  createEffect(
    on(
      [refreshInterval, refreshOnKey, refreshViewKey, canRefreshRoot],
      ([intervalMs, refreshKey, viewKey, canRefresh]) => {
        if ((!intervalMs && !refreshKey) || !canRefresh) {
          return;
        }

        let pending = false;
        let disposed = false;
        let stale = false;

        function flushInvalidation() {
          if (stale) {
            refresh();
          }
        }

        function refresh() {
          const host = hostEl;
          const focused = host?.shadowRoot?.activeElement;

          if (
            disposed ||
            pending ||
            props.busy ||
            document.hidden ||
            !host?.getClientRects().length ||
            focused?.matches('input, textarea, select, [contenteditable]')
          ) {
            return;
          }

          pending = true;
          stale = false;
          const { meta } = props.root;

          props.onRunAction?.(
            {
              type: 'command',
              command: meta.command,
              subcommand: meta.subcommand,
              arguments: meta.arguments ?? {},
              options: meta.options ?? {},
              recordInTimeline: false,
              pendingUi: { presentation: 'none' },
            },
            {
              getWebRoot: () => currentRoot,
              renderSurface: props.renderSurface ?? null,
              onReplaceRoot: (next) => {
                if (!disposed && JSON.stringify(props.root.meta) === viewKey) {
                  props.onReplaceRoot?.(next);
                }
              },
              onCommandSettled: () => {
                pending = false;
                flushInvalidation();
              },
              uiExecutionPolicy: {
                recordInTimeline: false,
                suppressSystemMessage: true,
              },
            },
          );
        }

        const timer = intervalMs ? setInterval(refresh, intervalMs) : undefined;

        const unsubscribe = refreshKey
          ? watchWebFragmentRefresh(refreshKey, () => {
              stale = true;
              flushInvalidation();
            })
          : undefined;

        if (refreshKey) {
          document.addEventListener('visibilitychange', flushInvalidation);

          onCleanup(() =>
            document.removeEventListener('visibilitychange', flushInvalidation),
          );

          createEffect(on(() => props.busy, flushInvalidation));

          createEffect(
            on(ctx, (mount) => {
              const host = hostEl;

              if (!mount || !host) {
                return;
              }

              const observer = new ResizeObserver(flushInvalidation);
              observer.observe(host);

              // Check where focus landed after it leaves a control.
              const onFocusOut = () => queueMicrotask(flushInvalidation);
              mount.shadow.addEventListener('focusout', onFocusOut);

              onCleanup(() => {
                observer.disconnect();
                mount.shadow.removeEventListener('focusout', onFocusOut);
              });
            }),
          );
        }

        onCleanup(() => {
          disposed = true;
          clearInterval(timer);
          unsubscribe?.();
        });
      },
    ),
  );

  onMount(() => {
    const host = hostEl;

    if (!host) {
      return;
    }

    const shadow = host.attachShadow({ mode: 'open' });

    const baseStyle = document.createElement('style');
    baseStyle.setAttribute('data-web-base', '');
    baseStyle.textContent = BASE_STYLE_TEXT;

    const mount = document.createElement('div');
    shadow.append(baseStyle, mount);
    setCtx({ shadow, mount });
  });

  createEffect(() => {
    const previousInitialRanges = new Map(initialTimeRangesByGroup);

    initializeTimeFilterGroups(props.root);

    if (initialTimeRangesByGroup.size > previousInitialRanges.size) {
      setTimeRangesByGroup((previous) => {
        const next = new Map(previous);

        for (const [group, ranges] of initialTimeRangesByGroup) {
          if (!previousInitialRanges.has(group)) {
            next.set(group, ranges);
          }
        }

        return next;
      });
    }

    const selectedTreeTimeRanges = props.root.selectedTreeTimeRanges;

    if (selectedTreeTimeRanges !== undefined) {
      setTimeRangesByGroup((previous) => {
        const next = new Map(previous);

        for (const [group, ranges] of Object.entries(selectedTreeTimeRanges)) {
          initializedTimeFilterGroups.add(group);

          if (ranges.length > 0) {
            next.set(group, sortedTimeRanges(ranges));
          } else {
            next.delete(group);
          }
        }

        return next;
      });
    }

    setActiveToggleKeys(new Set<string>());
    setCurrentRoot(reconcileWebNodeRoot(props.root));
    setRootUpdateEpoch((previous) => previous + 1);
  });

  createEffect(() => {
    const tree = currentRoot.tree;

    if (tree.type !== 'element' || tree.tag === 'tree') {
      return;
    }

    const renderSurface = props.renderSurface ?? null;

    const dockAvailable =
      props.dockAvailable === true || props.renderSurface === 'dock';

    const actions = tree.props?.toolbarActions?.filter((action) =>
      isNodeVisibleOnSurface({
        visibleOnSurfaces: action.visibleOnSurfaces,
        action: action.action,
        renderSurface,
        dockAvailable,
      }),
    );

    const showRefresh =
      tree.props?.refreshable === true && currentRoot.meta != null;

    if (!showRefresh && (actions == null || actions.length === 0)) {
      return;
    }

    registerTreeToolbar(
      {
        showFilter: false,
        filterValue: () => '',
        filterPlaceholder: 'Filter',
        setFilterValue: () => {},
        showTreeControls: false,
        showRefresh,
        actions,
        runAction: (action) => {
          if (action.type === 'locate') {
            locateTarget(action, undefined);

            return;
          }

          if (
            runLocalWebAction({
              action,
              expandedById: treeItemExpandedById,
              expandTreeItems: null,
              revealContext,
              toggleContext,
              filterState: null,
              timeFilterState,
            })
          ) {
            return;
          }

          props.onRunAction?.(action, {
            onReplaceRoot: props.onReplaceRoot,
            getWebRoot: () => currentRoot,
            applyOptimisticMutations: applyLocalOptimisticMutations,
            promptRequestId: props.promptRequestId,
            renderSurface: props.renderSurface ?? null,
          });
        },
        collapseAll: () => {},
        expandAll: () => {},
        refresh: () => {
          const meta = currentRoot.meta;

          if (!meta) {
            return;
          }

          setActiveToggleKeys(new Set<string>());

          props.onRunAction?.(
            {
              type: 'command',
              command: meta.command,
              subcommand: meta.subcommand,
              arguments: meta.arguments ?? {},
              options: meta.options ?? {},
              recordInTimeline: false,
            },
            {
              onReplaceRoot: props.onReplaceRoot,
              getWebRoot: () => currentRoot,
              applyOptimisticMutations: applyLocalOptimisticMutations,
              promptRequestId: props.promptRequestId,
            },
          );
        },
      },
      rootToolbarId,
    );

    onCleanup(() => {
      registerTreeToolbar(null, rootToolbarId);
    });
  });

  createEffect(() => {
    const initialRevealedIds = currentRoot.initialRevealedIds ?? [];

    if (initialRevealedIds.length === 0) {
      return;
    }

    setRevealedIds((prev) => {
      const next = new Set(prev);

      for (const id of initialRevealedIds) {
        next.add(id);
      }

      return next;
    });
  });

  createEffect(() => {
    const c = ctx();

    if (!c) {
      return;
    }

    syncPayloadStylesheets({
      shadow: c.shadow,
      mount: c.mount,
      stylesheets: currentRoot.stylesheets,
    });
  });

  createEffect(() => {
    const c = ctx();

    if (!c) {
      return;
    }

    const mountScrollY = currentRoot.shadowMountOverflow !== 'hidden';

    c.mount.className = mountScrollY
      ? 'web-shadow-mount web-shadow-mount--scroll-y'
      : 'web-shadow-mount';
  });

  createEffect(() => {
    const c = ctx();

    if (!c) {
      return;
    }

    const busyAccessor = () => props.busy === true;

    const dispose = render(
      () => (
        <WebShadowUiBusyContext.Provider value={busyAccessor}>
          <div role="status" class="web-locate-status" hidden={!locateNotice()}>
            {locateNotice()}
          </div>
          <TreeItemExpandedStateContext.Provider value={treeItemExpandedById}>
            <WebRenderMetaContext.Provider value={() => currentRoot.meta}>
              <WebRenderSurfaceContext.Provider
                value={() => props.renderSurface ?? null}
              >
                <WebDockAvailableContext.Provider
                  value={() =>
                    props.dockAvailable === true ||
                    props.renderSurface === 'dock'
                  }
                >
                  <WebTreeToolbarRegisterContext.Provider
                    value={
                      props.onWebTreeToolbarChange ? registerTreeToolbar : null
                    }
                  >
                    <WebTreeHeaderElCallbackContext.Provider
                      value={props.onWebTreeHeaderEl ?? null}
                    >
                      <WebCurrentUserPubkeyContext.Provider
                        value={() => props.currentUserPubkey ?? null}
                      >
                        <WebRevealContext.Provider value={revealContext}>
                          <WebToggleContext.Provider value={toggleContext}>
                            <TreeTimeFilterStateContext.Provider
                              value={timeFilterState}
                            >
                              <WebPendingEntityContext.Provider
                                value={(entityKey) =>
                                  props.getEntityPending?.(entityKey) ?? {
                                    pending: false,
                                    label: null,
                                  }
                                }
                              >
                                <WebFileSuggestionInputContext.Provider
                                  value={props.onFileSuggestionInput ?? null}
                                >
                                  <TreeWidgetBulkExpandContext.Provider
                                    value={widgetBulkExpand}
                                  >
                                    <WebRootUpdateEpochContext.Provider
                                      value={rootUpdateEpoch}
                                    >
                                      <WebNodeRenderer
                                        root={currentRoot}
                                        onReplaceRoot={props.onReplaceRoot}
                                        onError={props.onError}
                                        promptRequestId={props.promptRequestId}
                                        speechSentences={speechSentences}
                                        activeSpeechSentenceIndex={
                                          activeSpeechSentenceIndex
                                        }
                                        onSpeechSentenceClick={
                                          onSpeechSentenceClick
                                        }
                                        onRunAction={(action, params) => {
                                          if (action.type === 'locate') {
                                            locateTarget(
                                              action,
                                              params?.expandTreeItems,
                                            );

                                            return;
                                          }

                                          props.onRunAction?.(action, {
                                            ...params,
                                            revealTarget:
                                              params?.revealTarget ??
                                              revealContext.reveal,
                                            hideRevealTarget:
                                              revealContext.hideReveal,
                                            getWebRoot: () => currentRoot,
                                            applyOptimisticMutations:
                                              applyLocalOptimisticMutations,
                                            webTargetRoot: c.shadow,
                                            renderSurface:
                                              props.renderSurface ?? null,
                                          });
                                        }}
                                      />
                                    </WebRootUpdateEpochContext.Provider>
                                  </TreeWidgetBulkExpandContext.Provider>
                                </WebFileSuggestionInputContext.Provider>
                              </WebPendingEntityContext.Provider>
                            </TreeTimeFilterStateContext.Provider>
                          </WebToggleContext.Provider>
                        </WebRevealContext.Provider>
                      </WebCurrentUserPubkeyContext.Provider>
                    </WebTreeHeaderElCallbackContext.Provider>
                  </WebTreeToolbarRegisterContext.Provider>
                </WebDockAvailableContext.Provider>
              </WebRenderSurfaceContext.Provider>
            </WebRenderMetaContext.Provider>
          </TreeItemExpandedStateContext.Provider>
        </WebShadowUiBusyContext.Provider>
      ),
      c.mount,
    );

    onCleanup(() => {
      dispose();
    });
  });

  const busy = () => props.busy === true;

  return (
    <div
      classList={{
        'web-ui-shadow-host-wrap': true,
        'web-ui-shadow-host-wrap--busy': busy(),
      }}
      aria-busy={busy() ? 'true' : undefined}
    >
      <div
        class="web-ui-shadow-host"
        classList={{
          'web-ui-shadow-host--timeline': props.renderSurface === 'timeline',
          'web-ui-shadow-host--dock': props.renderSurface === 'dock',
          'web-ui-shadow-host--modal': props.renderSurface === 'modal',
        }}
        ref={(el) => {
          hostEl = el;
        }}
      />
      {busy() ? (
        <div class="web-ui-shadow-busy-overlay" aria-hidden="true">
          <span class="web-ui-shadow-busy-label">Working…</span>
        </div>
      ) : null}
    </div>
  );
}
