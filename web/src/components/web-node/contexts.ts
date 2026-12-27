import type { Accessor } from 'solid-js';
import { createContext, useContext } from 'solid-js';

import type {
  WebAction,
  WebElementNode,
  WebNode,
  WebNodeRoot,
  WebRenderMeta,
  WebTreeTimeRange,
} from '@src/web/ui-schema';

import type {
  RunWebActionParams,
  WebEntityPendingState,
} from '../../commands/types';

export type WebFileSuggestionInputHandler = (
  input: HTMLTextAreaElement,
  active: boolean,
) => void;

/** Registers an opted-in textarea with a host-level file suggestion picker. */
export const WebFileSuggestionInputContext =
  createContext<WebFileSuggestionInputHandler | null>(null);

// ---------------------------------------------------------------------------
// Reveal context
// ---------------------------------------------------------------------------

export type WebRevealFormInput = NonNullable<
  Extract<WebAction, { type: 'reveal' }>['form']
>;

export type WebRevealContextValue = {
  isRevealed: (id: string) => boolean;
  reveal: (id: string, form?: WebRevealFormInput) => void;
  formInput: (id: string) => WebRevealFormInput | undefined;
  hideReveal: (id: string) => void;
  toggleReveal: (id: string) => void;
};

export const WebRevealContext = createContext<WebRevealContextValue | null>(
  null,
);

// ---------------------------------------------------------------------------
// Toggle context
// ---------------------------------------------------------------------------

export type WebToggleContextValue = {
  isActive: (key: string) => boolean;
  toggle: (key: string) => void;
};

export const WebToggleContext = createContext<WebToggleContextValue | null>(
  null,
);

// ---------------------------------------------------------------------------
// Tree toolbar registration (hoist into light-DOM slot)
// ---------------------------------------------------------------------------

/** Hoist tree chrome into a light-DOM slot (e.g. timeline sticky card head). */
export type WebTreeToolbarRegistration = {
  showFilter: boolean;
  filterValue: Accessor<string>;
  filterPlaceholder: string;
  setFilterValue: (value: string) => void;
  showTreeControls: boolean;
  showRefresh: boolean;
  actions: NonNullable<WebElementNode['props']>['toolbarActions'];
  runAction: (
    action: NonNullable<NonNullable<WebElementNode['props']>['action']>,
  ) => void;
  collapseAll: () => void;
  expandAll: () => void;
  refresh: () => void;
};

/** Web UI renders in a shadow root; timeline chrome is light DOM — publish controls here. */
export const WebTreeToolbarRegisterContext = createContext<
  | ((registration: WebTreeToolbarRegistration | null, treeId: symbol) => void)
  | null
>(null);

/** Root `.web-tree-header` node for timeline intersection (icon toolbar vs inline links). */
export const WebTreeHeaderElCallbackContext = createContext<
  ((el: HTMLElement | null) => void) | null
>(null);

// ---------------------------------------------------------------------------
// Tree item expanded state
// ---------------------------------------------------------------------------

/** Reserve the same handle gutter on all descendants of an opted-in reorder tree. */
export const TreeReorderGutterContext = createContext<Accessor<boolean>>(
  () => false,
);

export const TreeItemExpandedStateContext = createContext<Map<
  string,
  boolean
> | null>(null);

// ---------------------------------------------------------------------------
// Tree bulk expand / collapse
// ---------------------------------------------------------------------------

/** Bulk expand/collapse from the tree header; epoch increments on each user action. */
export type TreeBulkExpandState = {
  epoch: number;
  expanded: boolean;
};

export const TreeBulkExpandContext = createContext<
  Accessor<TreeBulkExpandState> | undefined
>(undefined);

/** Card-header controls span independent trees within one WebNodeRoot. */
export const TreeWidgetBulkExpandContext = createContext<
  Accessor<TreeBulkExpandState> | undefined
>(undefined);

// ---------------------------------------------------------------------------
// Tree expand request (programmatic per-id expansion)
// ---------------------------------------------------------------------------

export type TreeExpandRequest = {
  epoch: number;
  ids: string[];
  collapseOthers?: boolean;
};

export const TreeExpandRequestContext =
  createContext<Accessor<TreeExpandRequest | null> | null>(null);

export const TreeExpandRequestSetterContext = createContext<
  ((ids: string[]) => void) | null
>(null);

// ---------------------------------------------------------------------------
// Tree filter state
// ---------------------------------------------------------------------------

export type TreeFilterState = {
  query: Accessor<string>;
  visibleIds: Accessor<Set<string> | null>;
  setValue: (value: string) => void;
};

export const TreeFilterStateContext = createContext<TreeFilterState | null>(
  null,
);

export const TreeDirectChildCountContext =
  createContext<Accessor<number> | null>(null);

export const TreeRootItemCountContext = createContext<Accessor<number> | null>(
  null,
);

export type TreeTimeRange = WebTreeTimeRange;

export type TreeTimeFilterState = {
  ranges: (group: string) => TreeTimeRange[];
  isActive: (group: string, key: string) => boolean;
  toggle: (group: string, range: TreeTimeRange) => void;
  setOnly: (group: string, range: TreeTimeRange) => void;
  remove: (group: string, key: string) => void;
  clear: (group: string) => void;
};

export const TreeTimeFilterStateContext =
  createContext<TreeTimeFilterState | null>(null);

export function isTreeTimeRangeActionActive(
  action: WebAction | undefined,
  state: TreeTimeFilterState | null,
): boolean {
  if (
    action?.type !== 'clientAction' ||
    action.action !== 'web.toggleTreeTimeRange'
  ) {
    return false;
  }

  const group = action.payload?.group;
  const key = action.payload?.key;

  return (
    typeof group === 'string' &&
    typeof key === 'string' &&
    state?.isActive(group, key) === true
  );
}

// ---------------------------------------------------------------------------
// Render meta / surface / user pubkey
// ---------------------------------------------------------------------------

/** Command that produced this WebNode tree; set in `WebNodeShadowRoot` for Refresh. */
export const WebRenderMetaContext = createContext<
  Accessor<WebRenderMeta | null> | undefined
>(undefined);

export const WebRenderSurfaceContext = createContext<
  Accessor<'dock' | 'modal' | 'timeline' | null> | undefined
>(undefined);

export const WebDockAvailableContext = createContext<
  Accessor<boolean> | undefined
>(undefined);

export type NodeVisibleOnSurfaceProps = {
  visibleOnSurfaces: Array<'dock' | 'modal' | 'timeline'> | undefined;
  action: WebAction | undefined;
  renderSurface: 'dock' | 'modal' | 'timeline' | null;
  dockAvailable: boolean;
};

export function isNodeVisibleOnSurface({
  visibleOnSurfaces,
  action,
  renderSurface,
  dockAvailable,
}: NodeVisibleOnSurfaceProps): boolean {
  if (
    action != null &&
    (action.type === 'command' || action.type === 'capability') &&
    action.surface === 'dock' &&
    !dockAvailable
  ) {
    return false;
  }

  if (visibleOnSurfaces == null) {
    return true;
  }

  return renderSurface !== null && visibleOnSurfaces.includes(renderSurface);
}

export const WebCurrentUserPubkeyContext = createContext<
  Accessor<string | null> | undefined
>(undefined);

export const WebEntityKeyContext = createContext<Accessor<string | null>>(
  () => null,
);

export const WebPendingEntityContext = createContext<
  (entityKey: string) => WebEntityPendingState
>(() => ({ pending: false, label: null }));

export const WebRootUpdateEpochContext = createContext<Accessor<number>>(
  () => 0,
);

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useWebRenderMeta(): Accessor<WebRenderMeta | null> {
  const ctx = useContext(WebRenderMetaContext);

  return () => (ctx !== undefined ? ctx() : null);
}

export function useWebCurrentUserPubkey(): Accessor<string | null> {
  const ctx = useContext(WebCurrentUserPubkeyContext);

  return () => (ctx !== undefined ? ctx() : null);
}

export function useWebEntityKey(): Accessor<string | null> {
  return useContext(WebEntityKeyContext);
}

export function useWebEntityPending(): Accessor<WebEntityPendingState> {
  const entityKey = useWebEntityKey();
  const getPending = useContext(WebPendingEntityContext);

  return () => {
    const key = entityKey();

    return key ? getPending(key) : { pending: false, label: null };
  };
}

// ---------------------------------------------------------------------------
// Renderer props type (shared across sub-components)
// ---------------------------------------------------------------------------

export type WebNodeRendererProps = {
  root?: WebNodeRoot;
  node?: WebNode;
  onReplaceRoot?: (root: WebNodeRoot) => void;
  onError?: (message: string) => void;
  promptRequestId?: string;
  speechSentences?: Accessor<string[] | undefined>;
  activeSpeechSentenceIndex?: Accessor<number | null | undefined>;
  onSpeechSentenceClick?: Accessor<
    ((index: number) => void) | null | undefined
  >;
  onRunAction?: (action: WebAction, params?: RunWebActionParams) => void;
};
