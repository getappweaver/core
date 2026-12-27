import type { JSX } from 'solid-js';
import { Show } from 'solid-js';

import type {
  RunWebActionParams,
  WebEntityPendingState,
} from '../commands/types';
import type { WebFileSuggestionInputHandler } from '../components/web-node/contexts';
import { WebCommandOutputModal } from '../components/WebCommandOutputModal';
import { WebNodeShadowRoot } from '../components/WebNodeShadowRoot';
import { splitPromptPayload } from '../socket/dispatch';

import type { ChromeHook } from './types';
import {
  CHROME_WEB_COMMAND_SOURCE_ID,
  chromePromptWebCommandSourceId,
} from './useChrome';

type ChromeOverlayProps = {
  chrome: ChromeHook;
  currentUserPubkey: string | null;
  dockAvailable: boolean;
  isWebUiBusy: (sourceId: string) => boolean;
  getWebEntityPending: (
    sourceId: string,
    entityKey: string,
  ) => WebEntityPendingState;
  onClose: () => void;
  onFileSuggestionInput?: WebFileSuggestionInputHandler;
  onRunWebAction: (
    action: import('@src/web/ui-schema').WebAction,
    params?: RunWebActionParams,
  ) => void;
};

export function ChromeOverlay(props: ChromeOverlayProps): JSX.Element {
  return (
    <Show when={props.chrome.chromeModal() !== null}>
      <WebCommandOutputModal
        title={props.chrome.chromeModal()!.title}
        iconUrl={props.chrome.chromeModal()!.iconUrl}
        ariaLabel={props.chrome.chromeModal()!.title}
        onClose={props.onClose}
        onFileSuggestionInput={props.onFileSuggestionInput}
        loading={props.chrome.chromeLoading()}
        error={props.chrome.chromeError()}
        text={props.chrome.chromeText()}
        web={props.chrome.chromeWeb()}
        currentUserPubkey={props.currentUserPubkey}
        dockAvailable={props.dockAvailable}
        onReplaceWeb={(root) => props.chrome.setChromeWeb(root)}
        isWebUiBusy={props.isWebUiBusy}
        getWebEntityPending={props.getWebEntityPending}
        chromeWebCommandSourceId={CHROME_WEB_COMMAND_SOURCE_ID}
        onRunWebAction={(action, params) =>
          props.onRunWebAction(action, {
            ...params,
            uiExecutionPolicy: {
              ...params?.uiExecutionPolicy,
              recordInTimeline: false,
            },
            webCommandSourceId: CHROME_WEB_COMMAND_SOURCE_ID,
          })
        }
        chromePromptOverlay={() => {
          const session = props.chrome.chromePromptSession();

          if (session === null) {
            return null;
          }

          const payload = splitPromptPayload(session.prompt);

          const promptSourceId = chromePromptWebCommandSourceId(
            session.requestId,
          );

          return (
            <div class="chrome-prompt-panel">
              <Show when={payload.text !== null && payload.text !== ''}>
                <pre class="status-modal-text">{payload.text}</pre>
              </Show>
              <Show when={payload.web !== null}>
                <div class="status-modal-web">
                  <WebNodeShadowRoot
                    root={payload.web!}
                    promptRequestId={session.requestId}
                    currentUserPubkey={props.currentUserPubkey}
                    busy={props.isWebUiBusy(promptSourceId)}
                    getEntityPending={(entityKey) =>
                      props.getWebEntityPending(promptSourceId, entityKey)
                    }
                    onRunAction={(action, params) =>
                      props.onRunWebAction(action, {
                        ...params,
                        uiExecutionPolicy: {
                          ...params?.uiExecutionPolicy,
                          recordInTimeline: false,
                        },
                        webCommandSourceId: promptSourceId,
                      })
                    }
                    onFileSuggestionInput={props.onFileSuggestionInput}
                  />
                </div>
              </Show>
              <p class="chrome-prompt-hint muted">
                Reply in the composer and press Enter.
              </p>
            </div>
          );
        }}
      />
    </Show>
  );
}
