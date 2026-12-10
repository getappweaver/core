import { createEffect, Show } from 'solid-js';

import {
  companionApkAction,
  companionApkInstall,
  companionApkOffer,
  companionConnectionAction,
  companionHostInstallAction,
  companionHostInstallHint,
  companionHostUi,
  companionHostUiAction,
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
        <Show when={companionHostInstallHint()}>
          <section
            class="fips-connection-card__install-hint"
            aria-label="Set up your AppWeaver host"
          >
            <div>Set up AppWeaver on the computer you want to connect to.</div>
            <div class="fips-connection-card__toolbar">
              <button
                type="button"
                class="web-button"
                onClick={() => companionHostInstallAction('open')}
              >
                Install AppWeaver
              </button>
              <button
                type="button"
                class="web-button"
                onClick={() => companionHostInstallAction('dismiss')}
              >
                Already installed
              </button>
            </div>
          </section>
        </Show>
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
                disabled={companionApkInstall().busy}
                onClick={() => companionApkAction('download')}
              >
                {companionApkInstall().busy
                  ? 'Downloading…'
                  : `Download & install ${version()}`}
              </button>
            )}
          </Show>
        </div>
        <Show when={companionApkInstall().message}>
          <div role="status">{companionApkInstall().message}</div>
        </Show>
        <Show when={companionUiUpdate().message}>
          <div role="status">{companionUiUpdate().message}</div>
        </Show>
        <Show when={companionHostUi()?.connected && companionHostUi()}>
          {(host) => (
            <section aria-label="Companion host UI">
              <Show when={host().status}>
                {(status) => (
                  <>
                    <div>
                      Host {status().hostVersion} · Serving UI{' '}
                      {status().servedVersion ?? 'none'}
                    </div>
                    <Show when={status().needsBuild}>
                      <div>
                        {status().canBuild
                          ? `UI ${status().sourceVersion} needs a build.`
                          : 'Build the Companion UI on the host.'}
                      </div>
                    </Show>
                    <Show when={status().needsRestart && !status().needsBuild}>
                      <div>
                        {status().canRestart
                          ? 'Restart needed to serve the built UI.'
                          : 'Restart AppWeaver manually on the host.'}
                      </div>
                    </Show>
                  </>
                )}
              </Show>
              <div class="fips-connection-card__toolbar">
                <button
                  type="button"
                  class="web-button"
                  disabled={host().busy}
                  onClick={() => companionHostUiAction('status')}
                >
                  Check host UI
                </button>
                <Show
                  when={host().status?.needsBuild && host().status?.canBuild}
                >
                  <button
                    type="button"
                    class="web-button"
                    disabled={host().busy || host().status?.building}
                    onClick={() => companionHostUiAction('build')}
                  >
                    Build UI
                  </button>
                </Show>
                <Show
                  when={
                    host().status?.needsRestart &&
                    !host().status?.needsBuild &&
                    host().status?.canRestart
                  }
                >
                  <button
                    type="button"
                    class="web-button"
                    disabled={host().busy || host().status?.building}
                    onClick={() => companionHostUiAction('restart')}
                  >
                    Restart host
                  </button>
                </Show>
              </div>
              <Show when={host().message}>
                <div role="status">{host().message}</div>
              </Show>
            </section>
          )}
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
