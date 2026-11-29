export type DockPosition = 'left' | 'right' | 'hidden';

export type LayoutPrefs = {
  dockPosition: DockPosition;
  dockResizable: boolean;
  dockWidthPx: number;
  /** 0 means unlimited expanded dock cards. */
  dockExpandedLimit: number;
  composerHeightPx: number | null;
};

export const DESKTOP_LAYOUT_STORAGE_KEY = 'appweaver.desktop-layout';

export const MIN_COMPOSER_HEIGHT_PX = 72;
export const COMPOSER_RESIZER_HEIGHT_PX = 8;
export const MIN_TIMELINE_HEIGHT_PX = 120;

export const DEFAULT_LAYOUT_PREFS: LayoutPrefs = {
  dockPosition: 'left',
  dockResizable: true,
  dockWidthPx: 480,
  dockExpandedLimit: 1,
  composerHeightPx: null,
};

const MIN_DOCK_WIDTH_PX = 260;
const MAX_DOCK_WIDTH_PX = 860;
const MIN_MAIN_WIDTH_PX = 360;
const DOCK_RESIZER_WIDTH_PX = 8;

function isDockPosition(value: unknown): value is DockPosition {
  return value === 'left' || value === 'right' || value === 'hidden';
}

export function clampDockWidth(value: number): number {
  const viewportMax =
    typeof window === 'undefined'
      ? MAX_DOCK_WIDTH_PX
      : Math.max(
          MIN_DOCK_WIDTH_PX,
          window.innerWidth - MIN_MAIN_WIDTH_PX - DOCK_RESIZER_WIDTH_PX,
        );

  return Math.min(
    Math.min(MAX_DOCK_WIDTH_PX, viewportMax),
    Math.max(MIN_DOCK_WIDTH_PX, value),
  );
}

export function clampComposerHeight(value: number): number {
  if (!Number.isFinite(value)) {
    return MIN_COMPOSER_HEIGHT_PX;
  }

  return Math.max(MIN_COMPOSER_HEIGHT_PX, Math.round(value));
}

function normalizeComposerHeight(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  return clampComposerHeight(value);
}

function normalizeDockExpandedLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_LAYOUT_PREFS.dockExpandedLimit;
  }

  return Math.max(0, Math.floor(value));
}

export function readLayoutPrefs(): LayoutPrefs {
  try {
    const raw = window.localStorage.getItem(DESKTOP_LAYOUT_STORAGE_KEY);

    if (!raw) {
      return DEFAULT_LAYOUT_PREFS;
    }

    const parsed = JSON.parse(raw) as Partial<LayoutPrefs>;

    return {
      dockPosition: isDockPosition(parsed.dockPosition)
        ? parsed.dockPosition
        : DEFAULT_LAYOUT_PREFS.dockPosition,
      dockResizable:
        typeof parsed.dockResizable === 'boolean'
          ? parsed.dockResizable
          : DEFAULT_LAYOUT_PREFS.dockResizable,
      dockWidthPx:
        typeof parsed.dockWidthPx === 'number'
          ? clampDockWidth(parsed.dockWidthPx)
          : DEFAULT_LAYOUT_PREFS.dockWidthPx,
      dockExpandedLimit: normalizeDockExpandedLimit(parsed.dockExpandedLimit),
      composerHeightPx: normalizeComposerHeight(parsed.composerHeightPx),
    };
  } catch {
    return DEFAULT_LAYOUT_PREFS;
  }
}
