import { createEffect, Show } from 'solid-js';

import {
  companionApkAction,
  companionApkOffer,
  companionConnectionAction,
  companionUiUpdate,
  connection,
  connectionControlsReady,
  connectionCopied,
} from '../../socket/companion';

import { cardHeadCopyIcon } from './timelineCardHeadIcons';
import { TimelineCollapsibleCard } from './TimelineCollapsibleCard';

export function FipsConnectionCard(props: { onDismiss: () => void }) {
  createEffect(() => {
    if (connectionControlsReady()) {
      companionApkAction('check');
    }
  });

  const actionsDisabled = () => !connectionControlsReady() || connection().busy;
  const title = () => <strong>FIPS connection</strong>;

  const copy = () => (
    <button
      type="button"
      class="tag tag-button card-head-chrome-btn card-head-tree-toolbar-btn"
      title={
        connectionCopied()
          ? 'Connection history copied'
          : 'Copy connection history'
      }
      aria-label={
        connectionCopied()
          ? 'Connection history copied'
          : 'Copy connection history'
      }
      disabled={!connection().history.length}
      onClick={() => companionConnectionAction('copy')}
    >
      {cardHeadCopyIcon()}
    </button>
  );

  return (
    <TimelineCollapsibleCard
      class="card fips-connection-card"
      onDismiss={props.onDismiss}
      dismissAriaLabel="Close FIPS connection card"
      expandedHead={<div class="card-head-leading">{title()}</div>}
      expandedHeadToolbar={copy()}
      collapsedHeadSummary={
        <>
          {title()} · {connection().status}
        </>
      }
      collapsedHeadToolbar={copy()}
    >
      <div class="fips-connection-card__body">
        <div role="status">{connection().status}</div>
        <div class="fips-connection-card__toolbar">
          <button
            type="button"
            class="web-button"
            disabled={actionsDisabled()}
            onClick={() => companionConnectionAction('connect')}
          >
            Connect
          </button>
          <button
            type="button"
            class="web-button"
            disabled={actionsDisabled()}
            onClick={() => companionConnectionAction('scan')}
          >
            Scan (New)
          </button>
          <Show
            when={['available', 'retry', 'matching'].includes(
              companionUiUpdate().state,
            )}
          >
            <button
              type="button"
              class="web-button"
              disabled={actionsDisabled()}
              onClick={() => companionConnectionAction('update')}
            >
              {companionUiUpdate().state === 'available'
                ? 'Update UI'
                : companionUiUpdate().state === 'matching'
                  ? 'Use host UI'
                  : 'Check for UI update'}
            </button>
          </Show>
          <Show when={companionApkOffer()}>
            {(version) => (
              <button
                type="button"
                class="web-button"
                onClick={() => companionApkAction('download')}
              >
                Download APK {version()}
              </button>
            )}
          </Show>
        </div>
        <Show when={companionUiUpdate().message}>
          <div role="status">{companionUiUpdate().message}</div>
        </Show>
        <Show when={connection().history.length}>
          <details>
            <summary>
              Connection history ({connection().history.length})
            </summary>
            <Show when={connection().canClearHistory}>
              <button
                type="button"
                class="web-button"
                disabled={!connectionControlsReady()}
                onClick={() => companionConnectionAction('clear')}
              >
                Clear history
              </button>
            </Show>
            <pre>{connection().history.join('\n')}</pre>
          </details>
        </Show>
      </div>
    </TimelineCollapsibleCard>
  );
}
