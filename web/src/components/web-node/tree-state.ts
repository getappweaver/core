import type { WebAction, WebNode } from '@src/web/ui-schema';

import { writeClipboardText } from '../../utils/clipboard';

import type {
  TreeFilterState,
  TreeTimeFilterState,
  WebRevealContextValue,
  WebToggleContextValue,
} from './contexts';
import { refreshWebFragment } from './fragment-refresh';

// ---------------------------------------------------------------------------
// Tree item expanded state (module-level cache, keyed by scope id)
// ---------------------------------------------------------------------------

const treeItemExpandedByScope = new Map<string, Map<string, boolean>>();

export function getTreeItemExpandedStateForScope(
  scopeId: string | undefined,
): Map<string, boolean> {
  if (!scopeId) {
    return new Map<string, boolean>();
  }

  const existing = treeItemExpandedByScope.get(scopeId);

  if (existing) {
    return existing;
  }

  const created = new Map<string, boolean>();
  treeItemExpandedByScope.set(scopeId, created);

  return created;
}

export function clearTreeItemExpandedStateForScope(scopeId: string): void {
  treeItemExpandedByScope.delete(scopeId);
}

type SetTreeItemsExpandedProps = {
  node: WebNode;
  expandedById: Map<string, boolean>;
  expanded: boolean;
};

/** Include descendants whose components are unmounted under collapsed parents. */
export function setTreeItemsExpanded({
  node,
  expandedById,
  expanded,
}: SetTreeItemsExpandedProps): void {
  if (node.type !== 'element') {
    return;
  }

  if (node.tag === 'treeItem' && node.props?.id) {
    expandedById.set(node.props.id, expanded);
  }

  for (const child of [node.summary, ...(node.children ?? [])]) {
    if (child) {
      setTreeItemsExpanded({ node: child, expandedById, expanded });
    }
  }
}

export type FocusedTreeExpansionPlan = {
  focusedIds: string[];
  expandedIds: Set<string>;
  allIds: Set<string>;
};

const expandedOnce = new WeakMap<Map<string, boolean>, Set<string>>();
type ExpandOnceInput = {
  id: string;
  key: string;
  expandedById: Map<string, boolean>;
};
/** Additive and widget-local: repeated polling must not undo a user's later collapse. */
export function expandTreeItemOnce({
  id,
  key,
  expandedById,
}: ExpandOnceInput): boolean {
  let consumed = expandedOnce.get(expandedById);

  if (!consumed) {
    consumed = new Set();
    expandedOnce.set(expandedById, consumed);
  }

  const token = JSON.stringify([id, key]);

  if (consumed.has(token)) {
    return false;
  }

  consumed.add(token);
  expandedById.set(id, true);

  return true;
}

export function collectFocusedTreeItemExpansion(
  node: WebNode,
): FocusedTreeExpansionPlan {
  const focusedIds: string[] = [];
  const expandedIds = new Set<string>();
  const allIds = new Set<string>();

  function visit(current: WebNode): boolean {
    if (current.type !== 'element') {
      return false;
    }

    let childHasFocused = false;

    for (const child of [current.summary, ...(current.children ?? [])]) {
      if (child && visit(child)) {
        childHasFocused = true;
      }
    }

    if (current.tag === 'treeItem') {
      const id = current.props?.id;

      if (id) {
        allIds.add(id);
      }

      const isSelfFocused = current.props?.focused === true;

      if (isSelfFocused && id) {
        focusedIds.push(id);
      }

      const shouldExpand = isSelfFocused || childHasFocused;

      if (shouldExpand && id) {
        expandedIds.add(id);
      }

      return shouldExpand;
    }

    return childHasFocused;
  }

  visit(node);

  return { focusedIds, expandedIds, allIds };
}

type ApplyFocusedTreeExpansionProps = {
  plan: FocusedTreeExpansionPlan;
  expandedById: Map<string, boolean>;
};

export function applyFocusedTreeExpansion({
  plan,
  expandedById,
}: ApplyFocusedTreeExpansionProps): void {
  if (plan.focusedIds.length === 0) {
    return;
  }

  for (const id of plan.allIds) {
    expandedById.set(id, plan.expandedIds.has(id));
  }
}

// ---------------------------------------------------------------------------
// Action helpers
// ---------------------------------------------------------------------------

export function expandTreeItemsForAction(
  action: WebAction,
  expandedById: Map<string, boolean> | null,
  expandTreeItems: ((ids: string[]) => void) | null,
): void {
  if (expandedById === null) {
    return;
  }

  if (action.type === 'reveal' || action.type === 'toggleReveal') {
    const ids = action.expandTreeItemIds ?? [];

    for (const id of ids) {
      expandedById.set(id, true);
    }

    expandTreeItems?.(ids);

    return;
  }

  if (action.type !== 'command') {
    return;
  }

  const ids = [
    ...(action.expandTreeItemIds ?? []),
    ...(action.refresh?.expandTreeItemIds ?? []),
  ];

  for (const id of ids) {
    expandedById.set(id, true);
  }

  expandTreeItems?.(ids);

  const fromOption = action.refresh?.expandTreeItemIdFromOption;

  if (fromOption === undefined) {
    return;
  }

  const value = action.options?.[fromOption.option];

  if (typeof value === 'string' && value.length > 0) {
    const id = fromOption.template.replace('$1', value);

    expandedById.set(id, true);
    expandTreeItems?.([id]);
  }
}

type RunLocalWebActionProps = {
  action: WebAction;
  expandedById: Map<string, boolean> | null;
  expandTreeItems: ((ids: string[]) => void) | null;
  revealContext: WebRevealContextValue | null;
  toggleContext: WebToggleContextValue | null;
  filterState: TreeFilterState | null;
  timeFilterState: TreeTimeFilterState | null;
};

export function runLocalWebAction({
  action,
  expandedById,
  expandTreeItems,
  revealContext,
  toggleContext,
  filterState,
  timeFilterState,
}: RunLocalWebActionProps): boolean {
  expandTreeItemsForAction(action, expandedById, expandTreeItems);

  if (action.type === 'reveal') {
    if (action.clearTreeFilter) {
      filterState?.setValue('');
    }

    revealContext?.reveal(action.targetId, action.form);

    return true;
  }

  if (action.type === 'hideReveal') {
    revealContext?.hideReveal(action.targetId);

    return true;
  }

  if (action.type === 'toggleReveal') {
    revealContext?.toggleReveal(action.targetId);

    return true;
  }

  if (action.type === 'clientAction') {
    const clientActionName = action.action.trim();

    if (clientActionName === 'web.refreshFragment') {
      const key = action.payload?.key;

      if (typeof key === 'string' && key.trim()) {
        refreshWebFragment(key.trim());
      }

      return true;
    }

    if (clientActionName === 'clipboard.writeText') {
      const text = action.payload?.text;

      if (typeof text === 'string') {
        void writeClipboardText(text).catch(() => {});
      }

      return true;
    }

    if (clientActionName === 'web.toggle') {
      const key = action.payload?.key;

      if (typeof key === 'string' && key.length > 0) {
        toggleContext?.toggle(key);
      }

      return true;
    }

    if (clientActionName === 'web.setTreeFilter') {
      const value = action.payload?.value;

      if (typeof value === 'string') {
        filterState?.setValue(value);
      }

      return true;
    }

    if (clientActionName === 'web.toggleTreeTimeRange') {
      const group = action.payload?.group;
      const key = action.payload?.key;
      const since = action.payload?.since;
      const until = action.payload?.until;

      if (
        typeof group === 'string' &&
        typeof key === 'string' &&
        typeof since === 'number' &&
        typeof until === 'number' &&
        until > since
      ) {
        timeFilterState?.toggle(group, { key, since, until });
      }

      return true;
    }

    if (clientActionName === 'web.setTreeTimeRange') {
      const group = action.payload?.group;
      const key = action.payload?.key;
      const since = action.payload?.since;
      const until = action.payload?.until;

      if (
        typeof group === 'string' &&
        typeof key === 'string' &&
        typeof since === 'number' &&
        typeof until === 'number' &&
        until > since
      ) {
        timeFilterState?.setOnly(group, { key, since, until });
      }

      return true;
    }

    if (clientActionName === 'web.clearTreeTimeRanges') {
      const group = action.payload?.group;

      if (typeof group === 'string') {
        timeFilterState?.clear(group);
      }

      return true;
    }

    if (clientActionName === 'web.toggleTreeFilter') {
      const value = action.payload?.value;

      if (typeof value === 'string') {
        const current = filterState?.query().trim().toLowerCase() ?? '';
        const next = value.trim();

        filterState?.setValue(current === next.toLowerCase() ? '' : next);
      }

      return true;
    }

    if (clientActionName === 'editableText.runCommand') {
      // Let the command runner read the mounted editable node before any
      // refresh/toggle can unmount it. The refreshed command result will leave
      // edit mode once save succeeds.
      return false;
    }
  }

  return false;
}
