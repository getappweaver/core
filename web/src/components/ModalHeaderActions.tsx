import type { JSX } from 'solid-js';

import { cardHeadSquareIcon } from './timeline/timelineCardHeadIcons';
import { WebButton } from './WebButton';

export type ModalHeaderActionsProps = {
  maximized: boolean;
  onToggleMaximize: () => void;
  onClose: () => void;
  closeAriaLabel: string;
  closeGlyph: string;
  extraActions?: JSX.Element;
};

export function ModalHeaderActions(
  props: ModalHeaderActionsProps,
): JSX.Element {
  return (
    <div class="modal-header-actions">
      {props.extraActions}
      <WebButton
        type="button"
        class="close-btn modal-maximize-btn"
        classList={{ 'modal-maximize-btn--active': props.maximized }}
        onClick={props.onToggleMaximize}
        aria-label={props.maximized ? 'Restore modal' : 'Maximize modal'}
        aria-pressed={props.maximized}
        title={props.maximized ? 'Restore' : 'Maximize'}
      >
        {cardHeadSquareIcon({ width: 16, height: 16 })}
      </WebButton>
      <WebButton
        type="button"
        class="close-btn"
        onClick={props.onClose}
        aria-label={props.closeAriaLabel}
      >
        {props.closeGlyph}
      </WebButton>
    </div>
  );
}
