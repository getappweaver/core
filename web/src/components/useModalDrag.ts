import type { Accessor, JSX } from 'solid-js';
import { createMemo, createSignal, onCleanup } from 'solid-js';

type DragOffset = {
  x: number;
  y: number;
};

type DragPreview = {
  left: number;
  top: number;
  width: number;
  height: number;
  dx: number;
  dy: number;
};

type UseModalDragProps = {
  maximized: Accessor<boolean>;
  modalRef: Accessor<HTMLElement | undefined>;
  headerRef: Accessor<HTMLElement | undefined>;
};

export type ModalDragState = {
  dragging: Accessor<boolean>;
  draggable: Accessor<boolean>;
  modalStyle: Accessor<JSX.CSSProperties | undefined>;
  outlineStyle: Accessor<JSX.CSSProperties | undefined>;
  shouldIgnoreBackdropClick: () => boolean;
  onHeaderPointerDown: (event: PointerEvent) => void;
};

function clampDelta(value: number, min: number, max: number): number {
  if (min > max) {
    return 0;
  }

  return Math.min(max, Math.max(min, value));
}

export function useModalDrag({
  maximized,
  modalRef,
  headerRef,
}: UseModalDragProps): ModalDragState {
  const [offset, setOffset] = createSignal<DragOffset>({ x: 0, y: 0 });
  const [dragging, setDragging] = createSignal(false);
  const [dragPreview, setDragPreview] = createSignal<DragPreview | null>(null);

  let activeCleanup: ((commit: boolean) => void) | null = null;
  let ignoreBackdropClick = false;

  const draggable = createMemo(() => !maximized());

  const modalStyle = createMemo<JSX.CSSProperties | undefined>(() => {
    if (maximized()) {
      return undefined;
    }

    const current = offset();

    if (current.x === 0 && current.y === 0) {
      return undefined;
    }

    return {
      position: 'relative',
      left: `${current.x}px`,
      top: `${current.y}px`,
    };
  });

  const outlineStyle = createMemo<JSX.CSSProperties | undefined>(() => {
    const preview = dragPreview();

    if (!preview || maximized()) {
      return undefined;
    }

    return {
      left: `${preview.left}px`,
      top: `${preview.top}px`,
      width: `${preview.width}px`,
      height: `${preview.height}px`,
      transform: `translate3d(${preview.dx}px, ${preview.dy}px, 0)`,
    };
  });

  const shouldIgnoreBackdropClick = (): boolean => {
    if (!ignoreBackdropClick) {
      return false;
    }

    ignoreBackdropClick = false;

    return true;
  };

  const onHeaderPointerDown = (event: PointerEvent): void => {
    if (maximized()) {
      return;
    }

    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }

    if (
      event.target instanceof Element &&
      event.target.closest(
        'button, a, input, select, textarea, .modal-header-actions',
      )
    ) {
      return;
    }

    const modalEl = modalRef();

    if (!modalEl) {
      return;
    }

    activeCleanup?.(false);

    event.preventDefault();

    const startRect = modalEl.getBoundingClientRect();
    const headerHeight = headerRef()?.getBoundingClientRect().height ?? 36;
    const startOffset = offset();
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const keepVisibleX = Math.min(startRect.width, 96);
    const minDx = -(startRect.right - keepVisibleX);
    const maxDx = window.innerWidth - startRect.left - keepVisibleX;
    const minDy = -startRect.top;

    const maxDy = Math.max(
      minDy,
      window.innerHeight -
        startRect.top -
        Math.min(startRect.height, headerHeight + 8),
    );

    let moved = false;
    let latestDx = 0;
    let latestDy = 0;

    const handlePointerMove = (moveEvent: PointerEvent): void => {
      latestDx = clampDelta(moveEvent.clientX - startClientX, minDx, maxDx);
      latestDy = clampDelta(moveEvent.clientY - startClientY, minDy, maxDy);

      if (!moved && (Math.abs(latestDx) > 2 || Math.abs(latestDy) > 2)) {
        moved = true;
      }

      if (!moved) {
        return;
      }

      setDragPreview({
        left: Math.round(startRect.left),
        top: Math.round(startRect.top),
        width: Math.round(startRect.width),
        height: Math.round(startRect.height),
        dx: Math.round(latestDx),
        dy: Math.round(latestDy),
      });
    };

    const handlePointerUp = (): void => {
      activeCleanup?.(true);
    };

    const handlePointerCancel = (): void => {
      activeCleanup?.(false);
    };

    activeCleanup = (commit: boolean) => {
      activeCleanup = null;
      setDragging(false);
      setDragPreview(null);
      document.body.classList.remove('modal-dragging');
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);

      if (commit && moved) {
        setOffset({
          x: Math.round(startOffset.x + latestDx),
          y: Math.round(startOffset.y + latestDy),
        });

        ignoreBackdropClick = true;

        window.setTimeout(() => {
          ignoreBackdropClick = false;
        }, 0);
      }
    };

    setDragging(true);
    document.body.classList.add('modal-dragging');
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
  };

  onCleanup(() => {
    activeCleanup?.(false);
  });

  return {
    dragging,
    draggable,
    modalStyle,
    outlineStyle,
    shouldIgnoreBackdropClick,
    onHeaderPointerDown,
  };
}
