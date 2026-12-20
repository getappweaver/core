import type { Accessor, JSX, Setter } from 'solid-js';
import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';

type MaximizeRect = {
  top: number;
  left: number;
  width: number;
  height: number;
};

export type ModalMaximizeState = {
  maximized: Accessor<boolean>;
  setMaximized: Setter<boolean>;
  toggleMaximized: () => void;
  backdropStyle: Accessor<JSX.CSSProperties | undefined>;
};

function resolveMaximizeContainer(): Element | null {
  if (typeof document === 'undefined') {
    return null;
  }

  // .workspace-main spans the full app area when the widget dock is hidden
  // or collapsed (< 900px), and only the timeline/chat pane when docked.
  return (
    document.querySelector('.workspace-main') ??
    document.querySelector('.app-shell')
  );
}

function readMaximizeRect(): MaximizeRect | null {
  const container = resolveMaximizeContainer();

  if (!container) {
    return null;
  }

  const rect = container.getBoundingClientRect();

  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

function sameRect(a: MaximizeRect | null, b: MaximizeRect | null): boolean {
  if (a === b) {
    return true;
  }

  if (!a || !b) {
    return false;
  }

  return (
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.height === b.height
  );
}

export function useModalMaximize(initialMaximized = false): ModalMaximizeState {
  const [maximized, setMaximized] = createSignal(initialMaximized);
  const [rect, setRect] = createSignal<MaximizeRect | null>(null);

  const toggleMaximized = (): void => {
    setMaximized((prev) => !prev);
  };

  createEffect(() => {
    if (!maximized()) {
      setRect(null);

      return;
    }

    const updateRect = (): void => {
      const next = readMaximizeRect();

      setRect((prev) => (sameRect(prev, next) ? prev : next));
    };

    updateRect();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(updateRect)
        : null;

    if (resizeObserver) {
      const workspaceMain = document.querySelector('.workspace-main');
      const appShell = document.querySelector('.app-shell');

      if (workspaceMain) {
        resizeObserver.observe(workspaceMain);
      }

      if (appShell && appShell !== workspaceMain) {
        resizeObserver.observe(appShell);
      }
    }

    const workspaceShell = document.querySelector('.workspace-shell');

    let mutationObserver: MutationObserver | null = null;

    if (workspaceShell && typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(updateRect);

      mutationObserver.observe(workspaceShell, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }

    window.addEventListener('resize', updateRect);

    onCleanup(() => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', updateRect);
    });
  });

  const backdropStyle = createMemo<JSX.CSSProperties | undefined>(() => {
    if (!maximized()) {
      return undefined;
    }

    const bounds = rect();

    if (!bounds) {
      return undefined;
    }

    return {
      top: `${bounds.top}px`,
      left: `${bounds.left}px`,
      width: `${bounds.width}px`,
      height: `${bounds.height}px`,
      right: 'auto',
      bottom: 'auto',
    };
  });

  return {
    maximized,
    setMaximized,
    toggleMaximized,
    backdropStyle,
  };
}
