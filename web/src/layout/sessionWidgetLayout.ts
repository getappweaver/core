import type { ChromeModalState } from '../chrome/types';
import type { TimelineItem } from '../types';

export type SessionWidgetItem = Extract<
  TimelineItem,
  { type: 'command_result' }
>;

export type SessionWidgetRestoreTarget = {
  command: string;
  subcommand: string;
};

export type SessionWidgetEntryLayout = {
  key: string;
  item: SessionWidgetItem;
  visible: boolean;
  expanded: boolean;
  expandedTreeItems?: Array<[string, boolean]>;
  scrollTop?: number;
  restoreTarget?: SessionWidgetRestoreTarget;
};

export type SessionWidgetLayout = {
  version: 1;
  updatedAt?: number;
  widgets: SessionWidgetEntryLayout[];
  modal: ChromeModalState | null;
};

const STORAGE_PREFIX = 'appweaver.session-widgets:';
const MAX_STORED_SESSION_LAYOUTS = 20;
const MAX_MEMORY_SESSION_LAYOUTS = 50;

const sessionLayoutsInMemory = new Map<string, SessionWidgetLayout>();

function cloneLayout(layout: SessionWidgetLayout): SessionWidgetLayout {
  return JSON.parse(JSON.stringify(layout)) as SessionWidgetLayout;
}

function setMemoryLayout(sessionId: string, layout: SessionWidgetLayout): void {
  sessionLayoutsInMemory.delete(sessionId);
  sessionLayoutsInMemory.set(sessionId, layout);

  while (sessionLayoutsInMemory.size > MAX_MEMORY_SESSION_LAYOUTS) {
    const oldestKey = sessionLayoutsInMemory.keys().next().value;

    if (oldestKey === undefined) {
      break;
    }

    sessionLayoutsInMemory.delete(oldestKey);
  }
}

function parseRestoreTarget(
  value: unknown,
): SessionWidgetRestoreTarget | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const candidate = value as Partial<SessionWidgetRestoreTarget>;

  if (
    typeof candidate.command === 'string' &&
    candidate.command.length > 0 &&
    typeof candidate.subcommand === 'string' &&
    candidate.subcommand.length > 0
  ) {
    return {
      command: candidate.command,
      subcommand: candidate.subcommand,
    };
  }

  return undefined;
}

function parseSessionWidgetLayout(raw: string): SessionWidgetLayout | null {
  try {
    const value = JSON.parse(raw) as unknown;

    if (!value || typeof value !== 'object') {
      return null;
    }

    const record = value as Partial<SessionWidgetLayout>;

    if (record.version !== 1 || !Array.isArray(record.widgets)) {
      return null;
    }

    const widgets = record.widgets
      .filter(
        (widget): widget is SessionWidgetEntryLayout =>
          widget !== null &&
          typeof widget === 'object' &&
          typeof widget.key === 'string' &&
          typeof widget.visible === 'boolean' &&
          typeof widget.expanded === 'boolean' &&
          widget.item?.type === 'command_result' &&
          widget.item.timelineSingletonKey === widget.key,
      )
      .map((widget) => {
        const restoreTarget = parseRestoreTarget(widget.restoreTarget);

        return {
          ...widget,
          expandedTreeItems: Array.isArray(widget.expandedTreeItems)
            ? widget.expandedTreeItems.filter(
                (entry) =>
                  Array.isArray(entry) &&
                  entry.length === 2 &&
                  typeof entry[0] === 'string' &&
                  typeof entry[1] === 'boolean',
              )
            : undefined,
          scrollTop:
            typeof widget.scrollTop === 'number' &&
            Number.isFinite(widget.scrollTop) &&
            widget.scrollTop >= 0
              ? widget.scrollTop
              : undefined,
          ...(restoreTarget ? { restoreTarget } : {}),
        };
      });

    const modal = record.modal;

    const updatedAt =
      typeof record.updatedAt === 'number' &&
      Number.isFinite(record.updatedAt) &&
      record.updatedAt >= 0
        ? record.updatedAt
        : undefined;

    return {
      version: 1,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      widgets,
      modal:
        modal &&
        typeof modal.command === 'string' &&
        typeof modal.subcommand === 'string' &&
        typeof modal.title === 'string'
          ? modal
          : null,
    };
  } catch {
    return null;
  }
}

type StoredSessionEntry = {
  key: string;
  updatedAt: number;
  size: number;
};

function readEntryUpdatedAt(raw: string): number {
  try {
    const parsed = JSON.parse(raw) as { updatedAt?: unknown };

    return typeof parsed.updatedAt === 'number' &&
      Number.isFinite(parsed.updatedAt) &&
      parsed.updatedAt >= 0
      ? parsed.updatedAt
      : 0;
  } catch {
    return 0;
  }
}

function listOtherStoredSessionEntries(
  excludeKey: string,
): StoredSessionEntry[] {
  const entries: StoredSessionEntry[] = [];

  try {
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);

      if (!key || !key.startsWith(STORAGE_PREFIX) || key === excludeKey) {
        continue;
      }

      const raw = window.localStorage.getItem(key) ?? '';

      entries.push({
        key,
        updatedAt: readEntryUpdatedAt(raw),
        size: raw.length,
      });
    }
  } catch {
    return [];
  }

  return entries.sort((left, right) => {
    if (left.updatedAt !== right.updatedAt) {
      return left.updatedAt - right.updatedAt;
    }

    return right.size - left.size;
  });
}

export function readSessionWidgetLayout(
  sessionId: string,
): SessionWidgetLayout | null {
  const cached = sessionLayoutsInMemory.get(sessionId);

  if (cached) {
    return cloneLayout(cached);
  }

  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${sessionId}`);

    if (!raw) {
      return null;
    }

    const parsed = parseSessionWidgetLayout(raw);

    if (!parsed) {
      return null;
    }

    setMemoryLayout(sessionId, cloneLayout(parsed));

    return parsed;
  } catch {
    return null;
  }
}

export function writeSessionWidgetLayout(
  sessionId: string,
  layout: SessionWidgetLayout,
): void {
  const storageKey = `${STORAGE_PREFIX}${sessionId}`;

  if (layout.widgets.length === 0 && layout.modal === null) {
    sessionLayoutsInMemory.delete(sessionId);

    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Storage removal is best-effort.
    }

    return;
  }

  const stamped: SessionWidgetLayout = {
    ...layout,
    updatedAt: Date.now(),
  };

  let serialized: string;

  try {
    serialized = JSON.stringify(stamped);
    setMemoryLayout(sessionId, JSON.parse(serialized) as SessionWidgetLayout);
  } catch (error) {
    console.warn(
      '[appweaver] Failed to serialize session widget layout.',
      error,
    );

    return;
  }

  const otherEntries = listOtherStoredSessionEntries(storageKey);

  while (otherEntries.length >= MAX_STORED_SESSION_LAYOUTS) {
    const evicted = otherEntries.shift();

    if (!evicted) {
      break;
    }

    try {
      window.localStorage.removeItem(evicted.key);
    } catch {
      break;
    }
  }

  try {
    window.localStorage.setItem(storageKey, serialized);

    return;
  } catch (initialError) {
    for (const entry of otherEntries) {
      try {
        window.localStorage.removeItem(entry.key);
        window.localStorage.setItem(storageKey, serialized);

        return;
      } catch {
        // Keep evicting older session snapshots until quota permits or none remain.
      }
    }

    console.warn(
      '[appweaver] Failed to persist session widget layout to localStorage; keeping in-memory copy.',
      initialError,
    );
  }
}
