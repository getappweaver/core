import type { JSX } from 'solid-js';
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from 'solid-js';

import type { ResourceAddress } from '@src/capabilities/resource-view.v1';
import { supportChatUrl } from '@src/nostr/support-room';
import type {
  WebPaymentRequest,
  WebPaymentStatus,
} from '@src/payments/web-types';
import {
  summarizeTimelineDiffFiles,
  type TimelineFileDiff,
} from '@src/timeline/types';
import type { NotificationInbox as Inbox } from '@src/web/notification-types';
import type { WebNodeRoot } from '@src/web/ui-schema';

import type { ChatRunStatus } from './chat/types';
import { useChat } from './chat/useChat';
import { ChromeOverlay } from './chrome/ChromeOverlay';
import { HeaderChrome } from './chrome/HeaderChrome';
import { NotificationInbox } from './chrome/NotificationInbox';
import type { ChromeModalState } from './chrome/types';
import { useChrome } from './chrome/useChrome';
import {
  ensureCommandDetail as ensureCommandDetailFromCatalog,
  resolveCommandDetail as resolveCommandDetailFromCatalog,
} from './commands/catalog';
import type { ComposerAiState } from './commands/types';
import { useCommandForms } from './commands/useCommandForms';
import { useCommands } from './commands/useCommands';
import { AndroidAppModal } from './components/AndroidAppModal';
import { BtwModal } from './components/BtwModal';
import { NostrSearchRelaysModal } from './components/NostrSearchRelaysModal';
import { FipsConnectionCard } from './components/timeline/FipsConnectionCard';
import { TimelineView } from './components/timeline/TimelineView';
import {
  clearTreeItemExpandedStateForScope,
  getTreeItemExpandedStateForScope,
} from './components/web-node/tree-state';
import { Composer } from './composer/components/Composer';
import { ComposerContextMenuButton } from './composer/components/ComposerContextMenuButton';
import { ComposerFilePicker } from './composer/components/ComposerFilePicker';
import { ComposerInterventionButton } from './composer/components/ComposerInterventionButton';
import { ComposerModelOverrideButton } from './composer/components/ComposerModelOverrideButton';
import {
  ComposerQueuePanel,
  type QueueActionInput,
} from './composer/components/ComposerQueuePanel';
import { ComposerSkillsButton } from './composer/components/ComposerSkillsButton';
import { ComposerWorkingButton } from './composer/components/ComposerWorkingButton';
import { useComposer } from './composer/useComposer';
import { useComposerUpload } from './composer/useComposerUpload';
import { ConnectOverlays } from './connect/ConnectOverlays';
import { useConnect } from './connect/useConnect';
import { NostrAuthProvider, useNostrAuth } from './contexts/NostrAuthContext';
import { isEmbeddedWebDemoMode, isWebDemoMode } from './demo/runtime';
import {
  clampComposerHeight,
  clampDockWidth,
  COMPOSER_RESIZER_HEIGHT_PX,
  DESKTOP_LAYOUT_STORAGE_KEY,
  type DockPosition,
  type LayoutPrefs,
  MIN_COMPOSER_HEIGHT_PX,
  MIN_TIMELINE_HEIGHT_PX,
  readLayoutPrefs,
} from './layout/desktopLayoutPrefs';
import {
  readSessionWidgetLayout,
  writeSessionWidgetLayout,
  type SessionWidgetItem,
  type SessionWidgetRestoreTarget,
} from './layout/sessionWidgetLayout';
import {
  SingletonDock,
  type DockedWidgetCard,
  type SingletonWidgetEntry,
  type TaskbarWidget,
} from './layout/SingletonDock';
import { resolveWidgetIconUrl } from './layout/widgetIcons';
import { SupportChatModal } from './nip29/SupportChatModal';
import { PaletteView } from './palette/PaletteView';
import { usePalette } from './palette/usePalette';
import { PaymentModal } from './payments/PaymentModal';
import { hasExpectedProcessRestart } from './processRestartStatus';
import { registerWebPushNotifications } from './register-web-push';
import { hasActivePluginInstallRestartStatus } from './restartStatus';
import { UniversalSearch } from './search/UniversalSearch';
import { SetupView } from './setup/SetupView';
import {
  companionPiperBridge,
  companionReady,
  isAndroidCompanion,
  onCompanionBack,
} from './socket/companion';
import { splitCommandOutput } from './socket/dispatch';
import { useSocket } from './socket/useSocket';
import { getStoryDomTarget } from './story/dom-targets';
import {
  emitStoryWalkthroughChange,
  emitStoryQuitRequested,
  emitStoryFillForm,
  emitStoryPassivePlaybackDiagnostic,
  emitStoryTargetHovered,
  emitStoryWidgetOpened,
  onStoryPassivePlaybackChange,
  onStoryCloseWidgetRequested,
  onStoryClearPromptsRequested,
  onStoryWalkthroughChange,
} from './story/events';
import { setStoryOpenWidgets } from './story/open-widgets';
import { canStorySandboxHandleCommand } from './story/sandbox';
import type {
  StoryPassivePlaybackState,
  StoryWalkthroughState,
} from './story/types';
import { WalkthroughOverlay } from './story/WalkthroughOverlay';
import {
  appendSystemMessageToTimeline,
  useTimeline,
} from './timeline/useTimeline';
import { isPiperTtsEnabled, preparePiperTts } from './tts/piper';
import type { CommandPayload, CommandDetail, TimelineItem } from './types';
import {
  createId,
  defaultPayload,
  fetchJson,
  getSubcommandQueryFromPalette,
  hasMissingRequiredInputs,
  matchesCommandToken,
  mergeCommandPayload,
  payloadFromPathTokens,
  scoreCommandMatch,
  scoreSubcommandMatch,
} from './utils';
import type { ToolIntervention } from './ws-types';

export function App(): JSX.Element {
  if (window.location.pathname === '/setup') {
    return (
      <NostrAuthProvider>
        <SetupView />
      </NostrAuthProvider>
    );
  }

  return (
    <NostrAuthProvider>
      <AppInner />
    </NostrAuthProvider>
  );
}

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}m`;
  }

  if (value >= 10_000) {
    return `${Math.round(value / 1_000)}k`;
  }

  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }

  return String(value);
}

function formatComposerContextStats(
  state: ComposerAiState | null,
): string | null {
  const stats = state?.contextStats;

  if (!stats) {
    return null;
  }

  const prefix = stats.estimated ? '≈' : '';

  if (stats.contextPercent === null) {
    return `${prefix}${formatTokenCount(stats.tokensTotal)}`;
  }

  return `${prefix}${formatTokenCount(stats.tokensTotal)} (${Math.round(stats.contextPercent)}%)`;
}

type DockResizeState = {
  startClientX: number;
  startWidthPx: number;
  position: Exclude<DockPosition, 'hidden'>;
};

type ComposerResizeState = {
  startClientY: number;
  startHeightPx: number;
  minHeightPx: number;
  maxHeightPx: number;
};

type HeaderWidget = {
  command: string;
  subcommand: string;
  source: 'builtin' | 'plugin';
  pluginAlias?: string;
  surface: 'modal' | 'timeline_singleton';
  label: string;
  modalTitle: string;
  icon?: string;
  order?: number;
};

type CoreUpdateResponse = {
  ok: boolean;
  update: {
    state: 'checking' | 'available' | 'up_to_date' | 'unavailable';
  } | null;
};

type WidgetQuery = {
  commandToken: string;
  subcommandToken: string | null;
};

type CommandResultTimelineItem = Extract<
  TimelineItem,
  { type: 'command_result' }
>;

const LAYOUT_SETTINGS_TIMELINE_ID = 'layout-settings';

const SKILLS_MANAGER_ICON_URL =
  resolveWidgetIconUrl({
    source: 'builtin',
    icon: '/src/commands/skills/renderers/skills.svg',
  }) ?? '';

function cleanQueryToken(value: string | null): string | null {
  const trimmed = value?.trim();

  return trimmed ? trimmed : null;
}

function parseWidgetQuery(search: string): WidgetQuery | null {
  const params = new URLSearchParams(search);

  const commandToken = cleanQueryToken(
    params.get('command') ?? params.get('cmd') ?? params.get('plugin'),
  );

  const subcommandToken = cleanQueryToken(
    params.get('subcommand') ??
      params.get('sub') ??
      (commandToken ? params.get('widget') : null),
  );

  if (commandToken) {
    return { commandToken, subcommandToken };
  }

  const widgetToken = cleanQueryToken(
    params.get('widget') ?? params.get('openWidget'),
  );

  if (!widgetToken) {
    return null;
  }

  const [widgetCommand, ...widgetRest] = widgetToken.split(/[/:\s]+/);
  const widgetSubcommand = widgetRest.join(' ');

  return {
    commandToken: widgetCommand!,
    subcommandToken: cleanQueryToken(widgetSubcommand),
  };
}

function AppInner(): JSX.Element {
  const CHAT_RUN_STATUS_STORAGE_PREFIX = 'appweaver.chat-run-status';
  const PIPER_TTS_AUTO_ATTEMPTED_KEY = 'appweaver.tts.piper-auto-attempted';

  const initialTimelineId = isWebDemoMode() ? 'demo' : '';

  function chatRunStatusStorageKey(scope: string): string {
    return `${CHAT_RUN_STATUS_STORAGE_PREFIX}:${scope}`;
  }

  function readChatRunStatus(scope: string): ChatRunStatus {
    const stored = window.localStorage.getItem(chatRunStatusStorageKey(scope));

    return stored === 'interrupted' ? 'interrupted' : 'idle';
  }

  const auth = useNostrAuth();

  const widgetQuery = parseWidgetQuery(window.location.search);

  const storyQuery = cleanQueryToken(
    new URLSearchParams(window.location.search).get('story'),
  );

  const isCaptureMode =
    new URLSearchParams(window.location.search).get('capture') === '1';

  const [queryStoryStartedKey, setQueryStoryStartedKey] = createSignal<
    string | null
  >(null);

  const [composerAiState, setComposerAiState] =
    createSignal<ComposerAiState | null>(null);

  let chatShellEl: HTMLElement | undefined;
  let composerShellEl: HTMLDivElement | undefined;
  let timelineEl: HTMLDivElement | undefined;
  let composerInputEl: HTMLTextAreaElement | undefined;

  const [commands, setCommands] = createSignal<CommandDetail[]>([]);

  const [timeline, setTimeline] = createSignal<TimelineItem[]>([
    {
      id: createId(),
      type: 'system',
      text: 'Ready. Use the / button to browse commands or type a message below.',
    },
  ]);

  const [firstUnreadId, setFirstUnreadId] = createSignal<string | null>(null);

  let pendingUnreadFocusSessionId: string | null = null;

  const [composerText, setComposerText] = createSignal('');

  let composerPasteAwaitingInput = false;

  const [loadingCommands, setLoadingCommands] = createSignal(true);
  const [agentWorking, setAgentWorking] = createSignal(false);

  const [paymentRequest, setPaymentRequest] =
    createSignal<WebPaymentRequest | null>(null);

  const [paymentStatus, setPaymentStatus] =
    createSignal<WebPaymentStatus | null>(null);

  const [interventionMode, setInterventionMode] = createSignal(false);

  const [toolInterventions, setToolInterventions] = createSignal<
    Record<string, ToolIntervention>
  >({});

  const [sessionDiffFiles, setSessionDiffFiles] = createSignal<
    TimelineFileDiff[]
  >([]);

  const sessionDiffSummary = createMemo(() =>
    summarizeTimelineDiffFiles(sessionDiffFiles()),
  );

  let sessionDiffSessionId: string | null = null;

  const [chatRunStatus, setChatRunStatus] = createSignal<ChatRunStatus>(
    readChatRunStatus(`timeline:${initialTimelineId}`),
  );

  const [timelineScrolledAwayFromBottom, setTimelineScrolledAwayFromBottom] =
    createSignal(false);

  let timelineBottomFadeFrame: number | null = null;
  let timelineBottomScrollFrame: number | null = null;
  let lastTimelineClientHeight = 0;

  const [activeFormId, setActiveFormId] = createSignal<string | null>(null);

  const [pendingPromptRequestId, setPendingPromptRequestId] = createSignal<
    string | null
  >(null);

  const [headerMenusOpen, setHeaderMenusOpen] = createSignal(false);
  const [androidAppOpen, setAndroidAppOpen] = createSignal(false);
  const [supportOpen, setSupportOpen] = createSignal(false);
  const [fipsCardOpen, setFipsCardOpen] = createSignal(isAndroidCompanion);

  const [nostrSearchRelaysOpen, setNostrSearchRelaysOpen] = createSignal(false);
  const [universalSearchOpen, setUniversalSearchOpen] = createSignal(false);

  const [notificationInbox, setNotificationInbox] = createSignal<Inbox | null>(
    null,
  );

  const [notificationsOpen, setNotificationsOpen] = createSignal(false);

  function openResourceAddress(address: ResourceAddress, title: string): void {
    void runWebAction({
      type: 'capability',
      operation: 'capability:v1:resource-view.open',
      consumerAlias: 'core:search',
      providerId: address.providerId,
      input: {
        resourceType: address.resourceType,
        resourceId: address.resourceId,
      },
      selection: 'auto',
      surface: address.surface ?? 'modal',
      modalTitle: title,
    });
  }

  const [pushBusy, setPushBusy] = createSignal(false);
  const [piperTtsBusy, setPiperTtsBusy] = createSignal(false);
  const [coreUpdateAvailable, setCoreUpdateAvailable] = createSignal(false);

  const [piperTtsEnabled, setPiperTtsEnabled] =
    createSignal(isPiperTtsEnabled());

  const [storyWalkthrough, setStoryWalkthrough] =
    createSignal<StoryWalkthroughState | null>(null);

  const [passivePlayback, setPassivePlayback] =
    createSignal<StoryPassivePlaybackState | null>(null);

  const [passiveCursor, setPassiveCursor] = createSignal<{
    x: number;
    y: number;
    visible: boolean;
    pressed: boolean;
    rippleKey: number;
  }>({ x: 36, y: 92, visible: false, pressed: false, rippleKey: 0 });

  const [lastPassiveActionKey, setLastPassiveActionKey] = createSignal<
    string | null
  >(null);

  const PASSIVE_CURSOR_ACTION_DELAY_MS = 620;
  const PASSIVE_TARGET_SCROLL_WAIT_MS = 2000;

  const [compactSessionRequestId, setCompactSessionRequestId] = createSignal<
    string | null
  >(null);

  const [compactSessionId, setCompactSessionId] = createSignal<string | null>(
    null,
  );

  let passiveActionQueue = Promise.resolve();
  let passiveHoveredElement: HTMLElement | null = null;

  const headerWidgetTargets = new Map<string, HTMLElement>();

  const [taskbarSingletonByKey, setTaskbarSingletonByKey] = createSignal<
    Record<string, SingletonWidgetEntry>
  >({});

  const [dockWidgetItemsByKey, setDockWidgetItemsByKey] = createSignal<
    Record<string, CommandResultTimelineItem>
  >({});

  const [layoutPrefs, setLayoutPrefs] =
    createSignal<LayoutPrefs>(readLayoutPrefs());

  const [desktopLayoutEnabled, setDesktopLayoutEnabled] = createSignal(false);
  const [desktopLayoutReady, setDesktopLayoutReady] = createSignal(false);

  const [touchPrimaryInput, setTouchPrimaryInput] = createSignal(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches,
  );

  const [queryWidgetOpenedKey, setQueryWidgetOpenedKey] = createSignal<
    string | null
  >(null);

  const [expandedDockWidgetKeys, setExpandedDockWidgetKeys] = createSignal<
    string[]
  >([]);

  const [widgetOpenOrder, setWidgetOpenOrder] = createSignal<string[]>([]);
  let widgetLayoutSaveTimer: number | null = null;
  let restoringWidgetLayout = false;
  let widgetLayoutGeneration = 0;

  const [restoredWidgetItems, setRestoredWidgetItems] = createSignal<
    SessionWidgetItem[]
  >([]);

  const widgetScrollByItem = new Map<string, number>();

  const widgetRestoreTargetByItem = new Map<
    string,
    SessionWidgetRestoreTarget
  >();

  let pendingModalRestore: {
    sessionId: string;
    modal: ChromeModalState;
  } | null = null;

  const [timelineId, setTimelineId] = createSignal<string>(initialTimelineId);
  const promptRequestBySession = new Map<string, string | null>();

  function setPromptForSession(sessionId: string, requestId: string): void {
    promptRequestBySession.set(sessionId, requestId);

    if (timelineId() === sessionId) {
      setPendingPromptRequestId(requestId);
    }
  }

  createEffect(() => {
    const sessionId = timelineId();

    if (sessionId) {
      promptRequestBySession.set(sessionId, pendingPromptRequestId());
    }
  });

  let dockResizeState: DockResizeState | null = null;
  let composerResizeState: ComposerResizeState | null = null;
  const dockCardElements = new Map<string, HTMLElement>();

  const [companionDockOpen, setCompanionDockOpen] = createSignal(false);

  // Closing the Companion drawer must not send its widgets back to the timeline.
  const dockVisible = createMemo(
    () =>
      isAndroidCompanion ||
      (desktopLayoutEnabled() && layoutPrefs().dockPosition !== 'hidden'),
  );

  function openCompanionDock(): void {
    if (companionDockOpen()) {
      return;
    }

    setCompanionDockOpen(true);

    document
      .querySelector<HTMLButtonElement>('#companion-widget-dock .close-btn')
      ?.focus({ preventScroll: true });
  }

  function closeCompanionDock(): void {
    setCompanionDockOpen(false);

    document
      .getElementById('companion-widget-dock-button')
      ?.focus({ preventScroll: true });
  }

  const appendSystemMessage = (text: string): void => {
    appendSystemMessageToTimeline(setTimeline, createId, text);
  };

  function setPersistedChatRunStatus(status: ChatRunStatus): ChatRunStatus {
    setChatRunStatus(status);

    const key = chatRunStatusStorageKey(chatRunStatusScope());

    if (status === 'idle') {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, status);
    }

    return status;
  }

  function chatRunStatusScope(): string {
    const currentSessionId = composerAiState()?.currentSessionId;

    return currentSessionId
      ? `session:${currentSessionId}`
      : `timeline:${timelineId()}`;
  }

  const chrome = useChrome();

  const [webFileSuggestionInput, setWebFileSuggestionInput] =
    createSignal<HTMLTextAreaElement | null>(null);

  function handleWebFileSuggestionInput(
    input: HTMLTextAreaElement,
    active: boolean,
  ): void {
    if (active) {
      setWebFileSuggestionInput(input);
    } else {
      setWebFileSuggestionInput((current) =>
        current === input ? null : current,
      );
    }
  }

  function insertWebFileSuggestionPath(value: string): void {
    const input = webFileSuggestionInput();

    if (!input) {
      return;
    }

    input.value = value;

    // The picker restores the selection in a microtask after insertion.
    // Notify the textarea after that so its query sees the new cursor position.
    requestAnimationFrame(() => {
      if (input.isConnected) {
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }
    });
  }

  let appendingTimelineCatchUp = false;
  let appendingSessionHistory = false;

  function persistSessionWidgetLayout(sessionId: string): void {
    if (isWebDemoMode()) {
      return;
    }

    const entries = taskbarSingletonByKey();
    const dockItems = dockWidgetItemsByKey();

    const timelineItems = timeline().filter(
      (item): item is SessionWidgetItem =>
        item.type === 'command_result' &&
        item.timelineSingletonKey !== undefined,
    );

    const keys = [
      ...widgetOpenOrder(),
      ...Object.keys(entries).filter((key) => !widgetOpenOrder().includes(key)),
    ];

    const subcommandSupportsSessionRestore = (
      commandName: string,
      subcommandName: string,
    ): boolean =>
      commands().some(
        (command) =>
          command.name === commandName &&
          command.subcommands.some(
            (entry) =>
              entry.name === subcommandName && entry.webSessionRestore === true,
          ),
      );

    const widgets = keys.flatMap((key) => {
      const entry = entries[key];

      const item =
        dockItems[key]?.id === entry?.itemId
          ? dockItems[key]
          : timelineItems.find((candidate) => candidate.id === entry?.itemId);

      if (!entry || !item) {
        return [];
      }

      const meta = item.web?.meta;
      const metaCommand = meta?.command ?? item.command;
      const metaSubcommand = meta?.subcommand ?? item.subcommand;

      const metaDiffersFromDock =
        metaCommand !== item.command || metaSubcommand !== item.subcommand;

      const canRestoreActiveView =
        item.web !== null &&
        subcommandSupportsSessionRestore(metaCommand, metaSubcommand) &&
        (item.web.sessionRestorePayload !== undefined ||
          !metaDiffersFromDock ||
          meta?.arguments !== undefined ||
          meta?.options !== undefined);

      const compactPayload = canRestoreActiveView
        ? (item.web?.sessionRestorePayload ??
          (meta?.arguments !== undefined || meta?.options !== undefined
            ? {
                arguments: meta?.arguments ?? {},
                options: meta?.options ?? {},
              }
            : item.values))
        : null;

      const restoreTarget = canRestoreActiveView
        ? metaDiffersFromDock
          ? { command: metaCommand, subcommand: metaSubcommand }
          : undefined
        : item.web === null
          ? widgetRestoreTargetByItem.get(item.id)
          : undefined;

      const persistedItem: SessionWidgetItem = canRestoreActiveView
        ? {
            ...item,
            values: compactPayload,
            web: null,
            text: null,
            clientView: null,
          }
        : item;

      return [
        {
          key,
          item: persistedItem,
          visible: entry.visible,
          expanded: expandedDockWidgetKeys().includes(key),
          expandedTreeItems: [...getTreeItemExpandedStateForScope(item.id)],
          scrollTop: widgetScrollByItem.get(item.id),
          ...(restoreTarget ? { restoreTarget } : {}),
        },
      ];
    });

    const modal = chrome.chromeModal();

    const savedModal = modal
      ? subcommandSupportsSessionRestore(modal.command, modal.subcommand)
        ? modal
        : null
      : pendingModalRestore?.sessionId === sessionId
        ? pendingModalRestore.modal
        : null;

    writeSessionWidgetLayout(sessionId, {
      version: 1,
      widgets,
      modal: savedModal,
    });
  }

  function scheduleSessionWidgetLayoutSave(sessionId: string): void {
    if (widgetLayoutSaveTimer !== null) {
      window.clearTimeout(widgetLayoutSaveTimer);
    }

    widgetLayoutSaveTimer = window.setTimeout(() => {
      widgetLayoutSaveTimer = null;

      if (timelineId() === sessionId && !restoringWidgetLayout) {
        persistSessionWidgetLayout(sessionId);
      }
    }, 250);
  }

  function restoreSessionWidgetLayout(sessionId: string): void {
    const layout = isWebDemoMode() ? null : readSessionWidgetLayout(sessionId);
    const widgets = layout?.widgets ?? [];

    for (const {
      item,
      expandedTreeItems,
      scrollTop,
      restoreTarget,
    } of widgets) {
      const expanded = getTreeItemExpandedStateForScope(item.id);

      for (const [id, value] of expandedTreeItems ?? []) {
        expanded.set(id, value);
      }

      if (scrollTop !== undefined) {
        widgetScrollByItem.set(item.id, scrollTop);
      }

      if (restoreTarget) {
        widgetRestoreTargetByItem.set(item.id, restoreTarget);
      }
    }

    setRestoredWidgetItems(widgets.map((widget) => widget.item));

    setWidgetOpenOrder(widgets.map((widget) => widget.key));

    setTaskbarSingletonByKey(
      Object.fromEntries(
        widgets.map((widget) => [
          widget.key,
          { itemId: widget.item.id, visible: widget.visible },
        ]),
      ),
    );

    setExpandedDockWidgetKeys(
      widgets.filter((widget) => widget.expanded).map((widget) => widget.key),
    );

    if (dockVisible()) {
      setDockWidgetItemsByKey(
        Object.fromEntries(widgets.map((widget) => [widget.key, widget.item])),
      );
    } else {
      setDockWidgetItemsByKey({});

      setTimeline(widgets.map((widget) => widget.item));
    }

    pendingModalRestore = layout?.modal
      ? { sessionId, modal: layout.modal }
      : null;
  }

  createEffect(() => {
    const sessionId = timelineId();

    void taskbarSingletonByKey();
    void dockWidgetItemsByKey();
    void expandedDockWidgetKeys();
    void widgetOpenOrder();
    void chrome.chromeModal();
    void timeline();

    if (sessionId && !restoringWidgetLayout) {
      scheduleSessionWidgetLayoutSave(sessionId);
    }
  });

  const connect = useConnect({
    auth,
  });

  const {
    connectLabel,
    handleConnectMenuClick,
    isConnected,
    isDisconnected,
    manageTitle,
  } = connect;

  let closeChromeModalRef: (() => void) | null = null;

  const [btwModal, setBtwModal] = createSignal<{
    parentSessionId: string;
    parentSessionTitle: string | null;
    initialPrompt: string | null;
  } | null>(null);

  const [agentPermissionsBySession, setAgentPermissionsBySession] =
    createSignal<
      Record<string, Array<{ requestId: string; prompt: WebNodeRoot }>>
    >({});

  function openBtwModal(initialPrompt: string | null): void {
    const sessionId = timelineId() || composerAiState()?.currentSessionId;

    if (!sessionId) {
      appendSystemMessage('Start or select a chat session before using btw.');

      return;
    }

    setBtwModal({
      parentSessionId: sessionId,
      parentSessionTitle: composerAiState()?.currentSessionTitle ?? null,
      initialPrompt,
    });
  }

  const {
    beginWebEntityPending,
    beginWebUiBusy,
    disconnectSocket,
    endWebEntityPending,
    endWebUiBusy,
    getWebEntityPendingFor,
    isWebUiBusyFor,
    modelStateUnavailable,
    pendingRequests,
    loadSessionTimeline,
    requestComposerAiState,
    sendSocketMessage,
    useSocketLifecycle,
    webUiBusyDigest,
    wsConnected,
  } = useSocket({
    auth,
    onNotificationInbox: setNotificationInbox,
    onAgentPermissions: (message) => {
      setAgentPermissionsBySession((prev) => ({
        ...prev,
        [message.sessionId]: message.permissions,
      }));
    },
    setTimeline,
    appendTimelineCatchUp: (update) => {
      appendingTimelineCatchUp = true;

      try {
        batch(() => setTimeline(update));
      } finally {
        appendingTimelineCatchUp = false;
      }
    },
    prependSessionHistory: (update) => {
      appendingSessionHistory = true;

      try {
        batch(() => setTimeline(update));
      } finally {
        appendingSessionHistory = false;
      }
    },
    timelineId,
    setTimelineId: (sessionId) => {
      const previousSessionId = timelineId();

      if (widgetLayoutSaveTimer !== null) {
        window.clearTimeout(widgetLayoutSaveTimer);
        widgetLayoutSaveTimer = null;
      }

      if (previousSessionId) {
        persistSessionWidgetLayout(previousSessionId);
      }

      for (const { itemId } of Object.values(taskbarSingletonByKey())) {
        clearTreeItemExpandedStateForScope(itemId);
      }

      widgetScrollByItem.clear();
      widgetRestoreTargetByItem.clear();
      widgetLayoutGeneration++;

      restoringWidgetLayout = true;

      try {
        batch(() => {
          setTimelineId(sessionId);
          setTimeline([]);
          setDockWidgetItemsByKey({});
          setTaskbarSingletonByKey({});
          setExpandedDockWidgetKeys([]);
          setWidgetOpenOrder([]);
          closeChromeModalRef?.();
          setFirstUnreadId(null);
          pendingUnreadFocusSessionId = null;
          lastTimelineClientHeight = timelineEl?.clientHeight ?? 0;
          setTimelineScrolledAwayFromBottom(false);

          setPendingPromptRequestId(
            promptRequestBySession.get(sessionId) ?? null,
          );

          setChatRunStatus(readChatRunStatus(`session:${sessionId}`));
          setSessionDiffFiles([]);
          restoreSessionWidgetLayout(sessionId);
        });
      } finally {
        restoringWidgetLayout = false;
      }
    },
    setFirstUnreadId: (eventId) => {
      setFirstUnreadId(eventId);
      pendingUnreadFocusSessionId = eventId ? timelineId() : null;
    },
    focusUnreadDivider: (sessionId, onFocused) => {
      requestAnimationFrame(() => {
        if (
          sessionId !== timelineId() ||
          document.visibilityState !== 'visible'
        ) {
          pendingUnreadFocusSessionId = null;

          return;
        }

        const divider = timelineEl?.querySelector<HTMLElement>(
          '.timeline-unread-divider',
        );

        if (!divider || !timelineEl) {
          pendingUnreadFocusSessionId = null;

          return;
        }

        timelineEl.scrollTop =
          divider.getBoundingClientRect().top -
          timelineEl.getBoundingClientRect().top +
          timelineEl.scrollTop -
          12;

        divider.focus({ preventScroll: true });
        pendingUnreadFocusSessionId = null;
        onFocused();
      });
    },
    setCommands,
    setComposerAiState,
    setLoadingCommands,
    setAgentWorking,
    setSessionDiffFiles,
    setToolInterventions,
    setPaymentRequest,
    setPaymentStatus,
    appendSystemMessage,
    createId,
    chat: {
      registerChatRequest: (requestId, sessionId) =>
        chat.registerChatRequest?.(requestId, sessionId),
      clearRequest: (requestId) => chat.clearRequest(requestId),
      handleStreamDiff: (requestId, files) =>
        chat.handleStreamDiff(requestId, files),
      handleStreamTool: (requestId, tool) =>
        chat.handleStreamTool(requestId, tool),
      handleStreamReasoningDelta: (requestId, deltaText) =>
        chat.handleStreamReasoningDelta(requestId, deltaText),
      handleStreamSummary: (requestId, id, text) =>
        chat.handleStreamSummary(requestId, id, text),
      handleStreamTextDelta: (requestId, deltaText) =>
        chat.handleStreamTextDelta(requestId, deltaText),
    },
    onSocketTeardown: () => {
      setNotificationInbox(null);
      setNotificationsOpen(false);

      if (
        hasActivePluginInstallRestartStatus() ||
        hasExpectedProcessRestart()
      ) {
        if (closeChromeModalRef) {
          closeChromeModalRef();
        } else {
          chrome.setChromeModal(null);
          chrome.setChromeLoading(false);
          chrome.setChromeText(null);
          chrome.setChromeWeb(null);
          chrome.setChromeError(null);
          chrome.setChromePromptSession(null);
        }
      } else if (chrome.chromeLoading()) {
        chrome.setChromeLoading(false);

        if (chrome.chromeModal()) {
          chrome.setChromeError('Connection lost while running command.');
        }
      }
    },
  });

  const chat = useChat({
    timelineId,
    setTimeline,
    createId,
    pendingRequests,
    sendSocketMessage,
    appendSystemMessage,
    setAgentWorking,
    setPromptForSession,
    setSessionDiffFiles,
    chatRunStatus,
    setChatRunStatus: setPersistedChatRunStatus,
    onChatResult: requestComposerAiState,
  });

  createEffect(() => {
    const state = composerAiState();

    if (state) {
      setInterventionMode(state.interventionEnabled);
    }
  });

  createEffect(() => {
    const sessionId = composerAiState()?.currentSessionId ?? null;

    if (sessionDiffSessionId === null) {
      sessionDiffSessionId = sessionId;

      return;
    }

    if (sessionId !== sessionDiffSessionId) {
      sessionDiffSessionId = sessionId;
      setSessionDiffFiles([]);

      setTimeline((current) =>
        current.filter(
          (item) =>
            item.type !== 'diff' || item.meta?.origin !== 'session_diff',
        ),
      );
    }
  });

  function toggleInterventionMode(): void {
    const enabled = !interventionMode();

    setInterventionMode(enabled);

    sendSocketMessage({
      type: 'set_intervention_mode',
      requestId: createId(),
      enabled,
    });
  }

  function resolveToolIntervention(props: {
    intervention: ToolIntervention;
    action: 'continue' | 'stop' | 'send';
    output: string | null;
    remember: boolean;
    ruleArgumentKey: string | null;
    rulePattern: string | null;
  }): void {
    sendSocketMessage({
      type: 'resolve_intervention',
      requestId: createId(),
      interventionId: props.intervention.id,
      action: props.action,
      output: props.output,
      remember: props.remember,
      ruleArgumentKey: props.ruleArgumentKey,
      rulePattern: props.rulePattern,
    });

    setToolInterventions((current) => {
      if (props.action === 'send') {
        return {
          ...current,
          [props.intervention.callId]: {
            ...props.intervention,
            output: props.output,
            submitted: true,
          },
        };
      }

      const next = { ...current };

      delete next[props.intervention.callId];

      return next;
    });

    if (props.action === 'stop') {
      chat.cancelChat();
    }
  }

  function showSessionDiff(): void {
    const files = sessionDiffFiles();
    const sessionId = composerAiState()?.currentSessionId;

    if (files.length === 0 || !sessionId) {
      appendSystemMessage('No session changes are available.');

      return;
    }

    const itemId = `session-diff-${sessionId}`;

    const item: TimelineItem = {
      id: itemId,
      type: 'diff',
      files,
      meta: {
        title: 'Session changes',
        subtitle: null,
        origin: 'session_diff',
        scopePath: null,
        stagedFiles: [],
      },
    };

    setTimeline((current) => [
      ...current.filter((entry) => entry.id !== itemId),
      item,
    ]);

    requestAnimationFrame(() => {
      timelineEl?.scrollTo({
        top: timelineEl.scrollHeight,
        behavior: 'smooth',
      });
    });
  }

  const demoHiddenHeaderWidgets = new Set([
    'bot:status',
    'plugins:install',
    'roadmap:list',
  ]);

  const headerChromeWidgets = createMemo<HeaderWidget[]>(() => {
    const out: HeaderWidget[] = [];

    for (const cmd of commands()) {
      for (const sub of cmd.subcommands) {
        const w = sub.webWidget;

        if (
          w?.placement === 'header' &&
          w.label &&
          (!isWebDemoMode() ||
            !demoHiddenHeaderWidgets.has(`${cmd.name}:${sub.name}`))
        ) {
          out.push({
            command: cmd.name,
            subcommand: sub.name,
            source: cmd.source ?? 'builtin',
            pluginAlias: cmd.pluginAlias,
            surface: w.surface,
            label: w.label,
            modalTitle: w.modalTitle,
            icon: w.icon,
            order: w.order,
          });
        }
      }
    }

    return out.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  });

  const rightChromeWidgets = createMemo<HeaderWidget[]>(() => {
    const out: HeaderWidget[] = [];

    for (const cmd of commands()) {
      for (const sub of cmd.subcommands) {
        const w = sub.webWidget;

        if (
          w?.placement === 'right' &&
          w.label &&
          (!isWebDemoMode() ||
            !demoHiddenHeaderWidgets.has(`${cmd.name}:${sub.name}`))
        ) {
          out.push({
            command: cmd.name,
            subcommand: sub.name,
            source: cmd.source ?? 'builtin',
            pluginAlias: cmd.pluginAlias,
            surface: w.surface,
            label: w.label,
            modalTitle: w.modalTitle,
            icon: w.icon,
            order: w.order,
          });
        }
      }
    }

    return out.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  });

  const visibleHeaderChromeWidgets = createMemo(() =>
    dockVisible()
      ? headerChromeWidgets().filter((w) => !isDockRoutedWidget(w))
      : headerChromeWidgets(),
  );

  function isDockRoutedWidget(widget: {
    command: string;
    subcommand: string;
    surface: 'modal' | 'timeline_singleton';
  }): boolean {
    return (
      widget.surface === 'timeline_singleton' ||
      (widget.command === 'file' && widget.subcommand === 'tree')
    );
  }

  const taskbarWidgets = createMemo<TaskbarWidget[]>(() => {
    const out: TaskbarWidget[] = [];

    for (const cmd of commands()) {
      for (const sub of cmd.subcommands) {
        const w = sub.webWidget;

        if (
          w?.placement === 'header' &&
          isDockRoutedWidget({
            command: cmd.name,
            subcommand: sub.name,
            surface: w.surface,
          }) &&
          (!isWebDemoMode() ||
            !demoHiddenHeaderWidgets.has(`${cmd.name}:${sub.name}`)) &&
          w.label
        ) {
          out.push({
            command: cmd.name,
            subcommand: sub.name,
            source: cmd.source ?? 'builtin',
            pluginAlias: cmd.pluginAlias,
            surface: w.surface,
            label: w.label,
            modalTitle: w.modalTitle,
            icon: w.icon,
            order: w.order,
          });
        }
      }
    }

    return out.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  });

  // Roadmap stays runnable and dock-routed, but its icon is not shown in
  // the widget dock buttons strip.
  const dockButtonWidgets = createMemo<TaskbarWidget[]>(() =>
    taskbarWidgets().filter(
      (widget) =>
        !(widget.command === 'roadmap' && widget.subcommand === 'list'),
    ),
  );

  const emptyDockInstaller = createMemo(() => {
    if (dockButtonWidgets().some((widget) => widget.source === 'plugin')) {
      return null;
    }

    return (
      dockButtonWidgets().find(
        (widget) =>
          widget.command === 'plugins' && widget.subcommand === 'install',
      ) ?? null
    );
  });

  const essentialDockApps = [
    {
      label: 'Todo',
      description: 'Track tasks',
      repo: 'nostr://_@getappweaver.com/relay.ngit.dev/todo',
    },
    {
      label: 'Files',
      description: 'Browse workspace files',
      repo: 'nostr://_@getappweaver.com/relay.ngit.dev/file',
    },
  ];

  async function openDockInstaller(catalogApp: string | null): Promise<void> {
    const installer = emptyDockInstaller();

    if (!installer || !wsConnected()) {
      return;
    }

    const command = await ensureCommandDetail(installer.command);

    const subcommand = command?.subcommands.find(
      (entry) => entry.name === installer.subcommand,
    );

    if (subcommand && wsConnected()) {
      await runCommand(installer.command, subcommand, {
        arguments: {},
        options: catalogApp ? { catalogApp } : {},
      });
    }
  }

  function tokenMatches(value: string | undefined, token: string): boolean {
    return value?.toLowerCase() === token.toLowerCase();
  }

  function resolveQueryWidget(query: WidgetQuery): HeaderWidget | null {
    const command = commands().find(
      (entry) =>
        tokenMatches(entry.name, query.commandToken) ||
        tokenMatches(entry.pluginAlias, query.commandToken) ||
        entry.aliases.some((alias) => tokenMatches(alias, query.commandToken)),
    );

    if (!command) {
      return null;
    }

    const subcommand = command.subcommands.find((entry) => {
      if (!entry.webWidget || entry.webWidget.placement !== 'header') {
        return false;
      }

      if (!query.subcommandToken) {
        return true;
      }

      return (
        tokenMatches(entry.name, query.subcommandToken) ||
        entry.aliases.some((alias) =>
          tokenMatches(alias, query.subcommandToken ?? ''),
        )
      );
    });

    const widget = subcommand?.webWidget;

    if (
      !subcommand ||
      !widget ||
      widget.placement !== 'header' ||
      !widget.label
    ) {
      return null;
    }

    return {
      command: command.name,
      subcommand: subcommand.name,
      source: command.source ?? 'builtin',
      pluginAlias: command.pluginAlias,
      surface: widget.surface,
      label: widget.label,
      modalTitle: widget.modalTitle,
      icon: widget.icon,
      order: widget.order,
    };
  }

  const dockedWidgetCards = createMemo<DockedWidgetCard[]>(() => {
    const dockItems = dockWidgetItemsByKey();

    const availableWidgets = new Map(
      taskbarWidgets().map((widget) => [
        taskbarDockKey(widget.command, widget.subcommand),
        widget,
      ]),
    );

    return widgetOpenOrder().reduce<DockedWidgetCard[]>((out, key) => {
      const entry = taskbarSingletonByKey()[key];
      const item = dockItems[key];

      if (!entry || !item || item.id !== entry.itemId) {
        return out;
      }

      const widget: TaskbarWidget = availableWidgets.get(key) ?? {
        command: item.command,
        subcommand: item.subcommand,
        source: 'builtin',
        surface: 'timeline_singleton',
        label: item.subcommand,
        modalTitle: `/${item.command} ${item.subcommand}`,
      };

      out.push({ key, widget, entry, item });

      return out;
    }, []);
  });

  function taskbarDockKey(command: string, subcommand: string): string {
    return `${command}:${subcommand}`;
  }

  function storyTargetHeaderWidgetKey(
    command: string,
    subcommand: string,
  ): string {
    return `${command}:${subcommand}`;
  }

  function storyWalkthroughTargetElement(): HTMLElement | null {
    const walkthrough = storyWalkthrough();

    if (walkthrough?.target?.type === 'web_node') {
      return getStoryDomTarget(walkthrough.target.targetId);
    }

    if (walkthrough?.target?.type !== 'header_widget') {
      return null;
    }

    const key = storyTargetHeaderWidgetKey(
      walkthrough.target.command,
      walkthrough.target.subcommand,
    );

    const selector = `[data-story-target="header-widget:${CSS.escape(key)}"]`;

    const visibleTarget = [
      ...document.querySelectorAll<HTMLElement>(selector),
    ].find((el) => el.offsetParent !== null);

    return visibleTarget ?? headerWidgetTargets.get(key) ?? null;
  }

  function storyPassivePlaybackTargetElement(): HTMLElement | null {
    const playback = passivePlayback();

    if (playback?.target?.type === 'web_node') {
      return getStoryDomTarget(playback.target.targetId);
    }

    if (playback?.target?.type !== 'header_widget') {
      return null;
    }

    const key = storyTargetHeaderWidgetKey(
      playback.target.command,
      playback.target.subcommand,
    );

    const selector = `[data-story-target="header-widget:${CSS.escape(key)}"]`;

    const visibleTarget = [
      ...document.querySelectorAll<HTMLElement>(selector),
    ].find((el) => el.offsetParent !== null);

    return visibleTarget ?? headerWidgetTargets.get(key) ?? null;
  }

  function movePassiveCursorToTarget(): void {
    const playback = passivePlayback();

    if (!isWebDemoMode() || !playback || playback.complete) {
      setPassiveCursor((prev) => ({ ...prev, visible: false }));

      return;
    }

    if (!playback.target) {
      return;
    }

    const target = storyPassivePlaybackTargetElement();

    if (!target) {
      emitStoryPassivePlaybackDiagnostic({
        storyId: playback.storyId,
        stepIndex: playback.stepIndex,
        message: `Missing passive story target for ${storyTargetDebugLabel(playback.target)}.`,
      });

      return;
    }

    const rect = target.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) {
      emitStoryPassivePlaybackDiagnostic({
        storyId: playback.storyId,
        stepIndex: playback.stepIndex,
        message: `Passive story target has an empty rectangle: ${storyTargetDebugLabel(playback.target)}.`,
      });

      return;
    }

    const nextX = rect.left + rect.width / 2;
    const nextY = rect.top + rect.height / 2;

    setPassiveCursor((prev) => {
      if (prev.visible) {
        return { ...prev, x: nextX, y: nextY, visible: true };
      }

      return {
        ...prev,
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
        visible: true,
      };
    });

    requestAnimationFrame(() => {
      setPassiveCursor((prev) => ({
        ...prev,
        x: nextX,
        y: nextY,
        visible: true,
      }));
    });
  }

  function storyTargetDebugLabel(
    target: StoryPassivePlaybackState['target'],
  ): string {
    if (!target) {
      return 'no target';
    }

    if (target.type === 'header_widget') {
      return `header_widget:${target.command}:${target.subcommand}`;
    }

    if (target.type === 'web_node') {
      return `web_node:${target.targetId}`;
    }

    return `${target.command}:${target.subcommand}`;
  }

  async function pressPassiveCursor(): Promise<void> {
    setPassiveCursor((prev) => ({
      ...prev,
      pressed: true,
      rippleKey: prev.rippleKey + 1,
    }));

    await new Promise((resolve) => window.setTimeout(resolve, 140));
    setPassiveCursor((prev) => ({ ...prev, pressed: false }));
  }

  function setPassiveHoveredElement(element: HTMLElement | null): void {
    if (passiveHoveredElement === element) {
      return;
    }

    passiveHoveredElement?.classList.remove('is-story-passive-hover');
    passiveHoveredElement = element;
    passiveHoveredElement?.classList.add('is-story-passive-hover');
  }

  type WaitForStoryTargetProps = {
    targetId: string;
    timeoutMs: number;
    intervalMs: number;
  };

  async function waitForStoryTarget({
    targetId,
    timeoutMs,
    intervalMs,
  }: WaitForStoryTargetProps): Promise<HTMLElement | null> {
    const start = performance.now();

    while (performance.now() - start < timeoutMs) {
      const target = getStoryDomTarget(targetId);

      if (target) {
        return target;
      }

      await new Promise((resolve) => window.setTimeout(resolve, intervalMs));
    }

    return getStoryDomTarget(targetId);
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function overflowClips(style: CSSStyleDeclaration): boolean {
    return [style.overflow, style.overflowX, style.overflowY].some(
      (value) => value !== 'visible',
    );
  }

  function firstClippingAncestor(target: HTMLElement): HTMLElement | null {
    for (let el = target.parentElement; el; el = el.parentElement) {
      if (overflowClips(getComputedStyle(el))) {
        return el;
      }
    }

    return null;
  }

  function storyTargetIsFullyInView(target: HTMLElement): boolean {
    const rect = target.getBoundingClientRect();
    const tolerance = 1;

    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }

    if (
      rect.left < -tolerance ||
      rect.top < -tolerance ||
      rect.right > window.innerWidth + tolerance ||
      rect.bottom > window.innerHeight + tolerance
    ) {
      return false;
    }

    for (let el = target.parentElement; el; el = el.parentElement) {
      if (!overflowClips(getComputedStyle(el))) {
        continue;
      }

      const ancestorRect = el.getBoundingClientRect();

      if (
        rect.left < ancestorRect.left - tolerance ||
        rect.top < ancestorRect.top - tolerance ||
        rect.right > ancestorRect.right + tolerance ||
        rect.bottom > ancestorRect.bottom + tolerance
      ) {
        return false;
      }
    }

    return true;
  }

  async function ensurePassiveTargetVisible(
    target: HTMLElement,
    playback: StoryPassivePlaybackState,
  ): Promise<void> {
    if (storyTargetIsFullyInView(target)) {
      return;
    }

    const scrollContext = firstClippingAncestor(target);
    const contextRect = scrollContext?.getBoundingClientRect();

    if (contextRect && playback.catchingUp !== true) {
      setPassiveCursor((prev) => ({
        ...prev,
        x: contextRect.left + contextRect.width / 2,
        y: contextRect.top + contextRect.height / 2,
        visible: true,
      }));
    }

    target.scrollIntoView({
      block: 'nearest',
      inline: 'center',
      behavior: playback.catchingUp === true ? 'auto' : 'smooth',
    });

    if (playback.catchingUp !== true) {
      await sleep(PASSIVE_TARGET_SCROLL_WAIT_MS);
    }

    movePassiveCursorToTarget();
  }

  async function typeIntoField(
    field: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ): Promise<void> {
    const resizeTextArea = () => {
      if (!(field instanceof HTMLTextAreaElement)) {
        return;
      }

      field.style.height = 'auto';
      field.style.height = `${field.scrollHeight}px`;
      field.style.overflowY = 'hidden';
    };

    field.value = '';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    resizeTextArea();

    for (const char of value) {
      field.value += char;

      field.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          data: char,
          inputType: 'insertText',
        }),
      );

      resizeTextArea();
      await new Promise((resolve) => window.setTimeout(resolve, 22));
    }
  }

  async function typePassiveFormValues(
    values: {
      arguments: Record<string, unknown>;
      options: Record<string, unknown>;
    },
    preferredField: HTMLElement | null,
  ): Promise<boolean> {
    const preferredFields =
      preferredField instanceof HTMLInputElement ||
      preferredField instanceof HTMLTextAreaElement
        ? [preferredField]
        : [];

    if (preferredFields.length > 0) {
      let typedPreferred = false;

      for (const field of preferredFields) {
        const name = field.name;
        const value = values.arguments[name] ?? values.options[name];

        if (typeof value !== 'string' && typeof value !== 'number') {
          continue;
        }

        await typeIntoField(field, String(value));
        typedPreferred = true;
      }

      return typedPreferred;
    }

    const documentFields = Array.from(
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input[name], textarea[name]',
      ),
    ).filter((field) => field.offsetParent !== null && !field.disabled);

    const fields = [...preferredFields, ...documentFields].filter(
      (field, index, list) => list.indexOf(field) === index,
    );

    let typed = false;

    for (const field of fields) {
      const name = field.name;
      const value = values.arguments[name] ?? values.options[name];

      if (typeof value !== 'string' && typeof value !== 'number') {
        continue;
      }

      await typeIntoField(field, String(value));
      typed = true;
    }

    return typed;
  }

  async function executePassivePlaybackAction(
    playback: StoryPassivePlaybackState,
  ): Promise<void> {
    const action = playback.action;

    if (!isWebDemoMode() || action.type === 'none') {
      return;
    }

    if (playback.catchingUp !== true) {
      await new Promise((resolve) =>
        window.setTimeout(resolve, PASSIVE_CURSOR_ACTION_DELAY_MS),
      );
    }

    if (action.type === 'open_widget') {
      setPassiveHoveredElement(null);

      const widget = headerChromeWidgets().find(
        (entry) =>
          entry.command === action.command &&
          entry.subcommand === action.subcommand,
      );

      if (!widget) {
        return;
      }

      const target = storyPassivePlaybackTargetElement();

      if (target) {
        await ensurePassiveTargetVisible(target, playback);
      }

      if (playback.catchingUp !== true) {
        await pressPassiveCursor();
      }

      if (
        widget.surface === 'timeline_singleton' ||
        (dockVisible() && isDockRoutedWidget(widget))
      ) {
        await openTaskbarWidgetForStory(widget);

        return;
      }

      openChromeWidget({
        command: widget.command,
        subcommand: widget.subcommand,
        title: widget.modalTitle,
        iconUrl: resolveWidgetIconUrl(widget),
      });

      emitStoryWidgetOpened({
        type: 'widget_opened',
        command: widget.command,
        subcommand: widget.subcommand,
      });

      return;
    }

    if (action.type === 'fill_form') {
      setPassiveHoveredElement(null);

      const field =
        playback.target?.type === 'web_node'
          ? await waitForStoryTarget({
              targetId: playback.target.targetId,
              timeoutMs: 1600,
              intervalMs: 80,
            })
          : null;

      if (field) {
        await ensurePassiveTargetVisible(field, playback);
      }

      const didType = await typePassiveFormValues(action.values, field);

      if (!didType) {
        emitStoryFillForm(action.values);
      }

      return;
    }

    if (action.type === 'scroll_to_bottom') {
      if (timelineEl) {
        timelineEl.scrollTo({
          top: timelineEl.scrollHeight,
          behavior: playback.catchingUp === true ? 'auto' : 'smooth',
        });

        scheduleTimelineBottomFadeUpdate();
      }

      return;
    }

    const target = await waitForStoryTarget({
      targetId: action.targetId,
      timeoutMs: 1600,
      intervalMs: 80,
    });

    if (!target) {
      emitStoryPassivePlaybackDiagnostic({
        storyId: playback.storyId,
        stepIndex: playback.stepIndex,
        message: `Could not execute passive story action; target not found: web_node:${action.targetId}.`,
      });

      return;
    }

    await ensurePassiveTargetVisible(target, playback);

    const rect = target.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) {
      emitStoryPassivePlaybackDiagnostic({
        storyId: playback.storyId,
        stepIndex: playback.stepIndex,
        message: `Could not execute passive story action; target is not visible: web_node:${action.targetId}.`,
      });

      return;
    }

    if (action.type === 'hover_target') {
      setPassiveHoveredElement(target);
      target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      emitStoryTargetHovered(action.targetId);

      return;
    }

    if (playback.catchingUp !== true) {
      await pressPassiveCursor();
    }

    target.click();
    window.setTimeout(() => setPassiveHoveredElement(null), 400);
  }

  async function openTaskbarWidgetForStory(widget: {
    command: string;
    subcommand: string;
    label: string;
  }): Promise<void> {
    if (isAndroidCompanion) {
      openCompanionDock();
    }

    const key = taskbarDockKey(widget.command, widget.subcommand);

    if (canStorySandboxHandleCommand(widget.command, widget.subcommand)) {
      setWidgetOpenOrder((order) => order.filter((entry) => entry !== key));

      setTaskbarSingletonByKey((prev) => {
        const rest = { ...prev };
        delete rest[key];

        return rest;
      });

      removeDockWidgetItem(key);

      setTimeline((prev) =>
        prev.filter(
          (item) =>
            item.type !== 'command_result' || item.timelineSingletonKey !== key,
        ),
      );

      const commandDetail = await ensureCommandDetail(widget.command);

      const subcommand = commandDetail?.subcommands.find(
        (entry) => entry.name === widget.subcommand,
      );

      if (!subcommand) {
        appendSystemMessage(
          `Unable to open /${widget.command} ${widget.subcommand} taskbar widget.`,
        );

        return;
      }

      await runCommand(widget.command, subcommand, defaultPayload(subcommand));

      emitStoryWidgetOpened({
        type: 'widget_opened',
        command: widget.command,
        subcommand: widget.subcommand,
      });

      return;
    }

    const existing = taskbarSingletonByKey()[key];

    const hasTimelineItem =
      existing !== undefined && hasTaskbarItem(key, existing);

    if (existing && hasTimelineItem) {
      if (dockVisible()) {
        setTaskbarSingletonByKey((prev) => ({
          ...prev,
          [key]: { ...existing, visible: true },
        }));

        expandDockWidget(key);
      } else if (existing.visible) {
        activateSingleTaskbarKey(key, existing.itemId, true);
      } else {
        setTimeline((prev) => {
          const rest: TimelineItem[] = [];
          let singleton: Extract<
            TimelineItem,
            { type: 'command_result' }
          > | null = null;

          for (const item of prev) {
            if (item.type === 'command_result' && item.id === existing.itemId) {
              singleton = item;
              continue;
            }

            rest.push(item);
          }

          return singleton ? [...rest, singleton] : prev;
        });

        activateSingleTaskbarKey(key, existing.itemId, true);
        scrollTimelineToBottomSoon();
      }

      emitStoryWidgetOpened({
        type: 'widget_opened',
        command: widget.command,
        subcommand: widget.subcommand,
      });

      return;
    }

    await toggleTaskbarWidget(widget);
  }

  function isTaskbarSubcommand(command: string, subcommand: string): boolean {
    const widget = taskbarWidgets().find(
      (w) => w.command === command && w.subcommand === subcommand,
    );

    return (
      widget !== undefined &&
      (widget.surface === 'timeline_singleton' || dockVisible())
    );
  }

  function getTaskbarDockValues(
    command: string,
    subcommand: string,
  ): CommandPayload | null {
    const key = taskbarDockKey(command, subcommand);

    if (dockVisible()) {
      return dockWidgetItemsByKey()[key]?.values ?? null;
    }

    const item = timeline().find(
      (entry) =>
        entry.type === 'command_result' && entry.timelineSingletonKey === key,
    );

    return item?.type === 'command_result' ? item.values : null;
  }

  function hasTaskbarItem(key: string, entry: SingletonWidgetEntry): boolean {
    if (dockVisible()) {
      return dockWidgetItemsByKey()[key]?.id === entry.itemId;
    }

    return timeline().some(
      (item) => item.type === 'command_result' && item.id === entry.itemId,
    );
  }

  function removeDockWidgetItem(key: string): void {
    setDockWidgetItemsByKey((prev) => {
      if (!(key in prev)) {
        return prev;
      }

      const next = { ...prev };
      delete next[key];

      return next;
    });
  }

  createEffect(
    on(dockVisible, (visible, previousVisible) => {
      if (previousVisible === undefined || visible === previousVisible) {
        return;
      }

      if (visible) {
        const entries = taskbarSingletonByKey();

        const dockItems = timeline().filter(
          (item): item is CommandResultTimelineItem =>
            item.type === 'command_result' &&
            item.timelineSingletonKey !== undefined &&
            entries[item.timelineSingletonKey]?.itemId === item.id,
        );

        if (dockItems.length === 0) {
          return;
        }

        setDockWidgetItemsByKey((prev) => {
          const next = { ...prev };

          for (const item of dockItems) {
            const key = item.timelineSingletonKey;

            if (key !== undefined) {
              next[key] = item;
            }
          }

          return next;
        });

        const dockItemIds = new Set(dockItems.map((item) => item.id));

        setTimeline((prev) => prev.filter((item) => !dockItemIds.has(item.id)));

        return;
      }

      const entries = taskbarSingletonByKey();

      const dockItems = Object.entries(dockWidgetItemsByKey())
        .filter(([key, item]) => entries[key]?.itemId === item.id)
        .map(([, item]) => item);

      if (dockItems.length === 0) {
        return;
      }

      setTimeline((prev) => [...prev, ...dockItems]);
      setDockWidgetItemsByKey({});
      scrollTimelineToBottomSoon();
    }),
  );

  function isHeaderWidgetActive(widget: {
    command: string;
    subcommand: string;
    surface: 'modal' | 'timeline_singleton';
  }): boolean {
    if (widget.surface !== 'timeline_singleton') {
      return false;
    }

    const key = taskbarDockKey(widget.command, widget.subcommand);

    const entry = taskbarSingletonByKey()[key];

    return dockVisible() ? entry !== undefined : entry?.visible === true;
  }

  function isStoryWidgetCurrentlyOpen(widget: {
    command: string;
    subcommand: string;
  }): boolean {
    const key = taskbarDockKey(widget.command, widget.subcommand);
    const entry = taskbarSingletonByKey()[key];

    return dockVisible()
      ? entry !== undefined && expandedDockWidgetKeys().includes(key)
      : entry?.visible === true;
  }

  function isTimelineCommandResultHidden(
    item: Extract<TimelineItem, { type: 'command_result' }>,
  ): boolean {
    const key = item.timelineSingletonKey;

    if (!key) {
      return false;
    }

    const entry = taskbarSingletonByKey()[key];

    if (dockVisible()) {
      return entry !== undefined;
    }

    return entry?.visible !== true;
  }

  function scheduleTimelineBottomFadeUpdate(): void {
    if (timelineBottomFadeFrame !== null) {
      return;
    }

    timelineBottomFadeFrame = requestAnimationFrame(() => {
      timelineBottomFadeFrame = null;
      updateTimelineBottomFade();
    });
  }

  function webNodeHasScrollTarget(
    node: import('@src/web/ui-schema').WebNode | undefined,
  ): boolean {
    if (!node || node.type !== 'element') {
      return false;
    }

    if (
      node.props?.scrollIntoViewOnMount === true ||
      node.props?.focused === true
    ) {
      return true;
    }

    return [node.summary, ...(node.children ?? [])].some((child) =>
      webNodeHasScrollTarget(child),
    );
  }

  function scrollTimelineToBottomSoon(): void {
    if (timelineBottomScrollFrame !== null) {
      return;
    }

    timelineBottomScrollFrame = requestAnimationFrame(() => {
      timelineBottomScrollFrame = null;

      if (timelineEl) {
        lastTimelineClientHeight = timelineEl.clientHeight;
        timelineEl.scrollTop = timelineEl.scrollHeight;
        scheduleTimelineBottomFadeUpdate();
      }
    });
  }

  function updateTimelineBottomFade(): void {
    if (!timelineEl) {
      if (timelineScrolledAwayFromBottom()) {
        setTimelineScrolledAwayFromBottom(false);
      }

      return;
    }

    const remaining =
      timelineEl.scrollHeight - timelineEl.scrollTop - timelineEl.clientHeight;

    const next = remaining > 4;

    if (timelineScrolledAwayFromBottom() !== next) {
      setTimelineScrolledAwayFromBottom(next);
    }
  }

  function syncTimelineBottomOnResize(): void {
    if (!timelineEl) {
      return;
    }

    const nextClientHeight = timelineEl.clientHeight;
    const heightChanged = nextClientHeight !== lastTimelineClientHeight;
    lastTimelineClientHeight = nextClientHeight;

    if (
      heightChanged &&
      !timelineScrolledAwayFromBottom() &&
      pendingUnreadFocusSessionId === null
    ) {
      timelineEl.scrollTop = timelineEl.scrollHeight;
    }

    updateTimelineBottomFade();
  }

  function handleTimelineScroll(): void {
    if (!timelineEl) {
      return;
    }

    if (timelineEl.clientHeight !== lastTimelineClientHeight) {
      syncTimelineBottomOnResize();

      return;
    }

    updateTimelineBottomFade();
  }

  function updateDockResize(event: PointerEvent): void {
    if (!dockResizeState) {
      return;
    }

    event.preventDefault();

    const delta =
      dockResizeState.position === 'left'
        ? event.clientX - dockResizeState.startClientX
        : dockResizeState.startClientX - event.clientX;

    setLayoutPrefs((prev) => ({
      ...prev,
      dockWidthPx: clampDockWidth(dockResizeState!.startWidthPx + delta),
    }));
  }

  function finishDockResize(): void {
    dockResizeState = null;
    document.body.classList.remove('workspace-resizing');
    window.removeEventListener('pointermove', updateDockResize);
    window.removeEventListener('pointerup', finishDockResize);
    window.removeEventListener('pointercancel', finishDockResize);
  }

  function startDockResize(event: PointerEvent): void {
    const position = layoutPrefs().dockPosition;

    if (!layoutPrefs().dockResizable || position === 'hidden') {
      return;
    }

    event.preventDefault();

    dockResizeState = {
      startClientX: event.clientX,
      startWidthPx: layoutPrefs().dockWidthPx,
      position,
    };

    document.body.classList.add('workspace-resizing');
    window.addEventListener('pointermove', updateDockResize);
    window.addEventListener('pointerup', finishDockResize);
    window.addEventListener('pointercancel', finishDockResize);
  }

  function measureMinComposerHeightPx(): number {
    if (!composerShellEl) {
      return MIN_COMPOSER_HEIGHT_PX;
    }

    const composerEl = composerShellEl.querySelector<HTMLElement>('.composer');

    if (!composerEl) {
      return MIN_COMPOSER_HEIGHT_PX;
    }

    const launcherEl =
      composerEl.querySelector<HTMLElement>('.command-launcher');

    const footerEl =
      composerShellEl.querySelector<HTMLElement>('.composer-footer');

    const launcherHeight = launcherEl?.getBoundingClientRect().height ?? 35;
    const footerHeight = footerEl?.getBoundingClientRect().height ?? 0;

    return Math.max(
      MIN_COMPOSER_HEIGHT_PX,
      Math.ceil(
        composerEl.offsetTop + Math.max(44, launcherHeight) + footerHeight + 6,
      ),
    );
  }

  function updateComposerResize(event: PointerEvent): void {
    if (!composerResizeState) {
      return;
    }

    event.preventDefault();

    const delta = composerResizeState.startClientY - event.clientY;
    const rawHeight = composerResizeState.startHeightPx + delta;

    const nextHeight =
      rawHeight <= composerResizeState.minHeightPx
        ? null
        : Math.min(
            composerResizeState.maxHeightPx,
            clampComposerHeight(rawHeight),
          );

    setLayoutPrefs((prev) => ({
      ...prev,
      composerHeightPx: nextHeight,
    }));
  }

  function finishComposerResize(): void {
    composerResizeState = null;
    document.body.classList.remove('composer-resizing');
    window.removeEventListener('pointermove', updateComposerResize);
    window.removeEventListener('pointerup', finishComposerResize);
    window.removeEventListener('pointercancel', finishComposerResize);
  }

  function startComposerResize(event: PointerEvent): void {
    if (
      (event.pointerType === 'mouse' && event.button !== 0) ||
      !chatShellEl ||
      !composerShellEl
    ) {
      return;
    }

    event.preventDefault();

    const maxHeightPx = Math.max(
      MIN_COMPOSER_HEIGHT_PX,
      chatShellEl.clientHeight -
        COMPOSER_RESIZER_HEIGHT_PX -
        MIN_TIMELINE_HEIGHT_PX,
    );

    const minHeightPx = Math.min(maxHeightPx, measureMinComposerHeightPx());

    composerResizeState = {
      startClientY: event.clientY,
      startHeightPx: composerShellEl.getBoundingClientRect().height,
      minHeightPx,
      maxHeightPx,
    };

    document.body.classList.add('composer-resizing');
    window.addEventListener('pointermove', updateComposerResize);
    window.addEventListener('pointerup', finishComposerResize);
    window.addEventListener('pointercancel', finishComposerResize);
  }

  function hideAllTaskbarPanels(): void {
    if (dockVisible()) {
      return;
    }

    const bottomTimelineItemId = timeline().at(-1)?.id;

    setTaskbarSingletonByKey((prev) => {
      const next: Record<string, SingletonWidgetEntry> = {};
      let changed = false;
      for (const [key, entry] of Object.entries(prev)) {
        if (entry.itemId !== bottomTimelineItemId && entry.visible) {
          changed = true;
          next[key] = { ...entry, visible: false };
        } else {
          next[key] = entry;
        }
      }

      return changed ? next : prev;
    });
  }

  function activateSingleTaskbarKey(
    key: string,
    itemId: string,
    visible: boolean,
  ): void {
    setTaskbarSingletonByKey((prev) => {
      const next: Record<string, SingletonWidgetEntry> = {};

      for (const [entryKey, entry] of Object.entries(prev)) {
        if (entryKey === key) {
          next[entryKey] = { itemId, visible };
          continue;
        }

        next[entryKey] = dockVisible() ? entry : { ...entry, visible: false };
      }

      if (!(key in next)) {
        next[key] = { itemId, visible };
      }

      return next;
    });

    if (dockVisible()) {
      expandDockWidget(key);
    }
  }

  function setTaskbarDockResult(params: {
    command: string;
    subcommand: string;
    values: CommandPayload;
    output: import('./commands/types').SplitCommandOutput;
    visible: boolean;
  }): void {
    const key = taskbarDockKey(params.command, params.subcommand);
    const existing = taskbarSingletonByKey()[key];

    setWidgetOpenOrder((order) =>
      order.includes(key) ? order : [...order, key],
    );

    if (dockVisible()) {
      const itemId = existing?.itemId ?? createId();

      setDockWidgetItemsByKey((prev) => ({
        ...prev,
        [key]: {
          id: itemId,
          type: 'command_result',
          command: params.command,
          subcommand: params.subcommand,
          subcommandTag: params.subcommand,
          values: params.values,
          text: params.output.text,
          web: params.output.web,
          clientView: params.output.clientView,
          timelineSingletonKey: key,
        },
      }));

      if (
        timeline().some(
          (item) =>
            item.type === 'command_result' && item.timelineSingletonKey === key,
        )
      ) {
        setTimeline((prev) =>
          prev.filter(
            (item) =>
              item.type !== 'command_result' ||
              item.timelineSingletonKey !== key,
          ),
        );
      }

      activateSingleTaskbarKey(key, itemId, params.visible);

      return;
    }

    removeDockWidgetItem(key);

    if (existing) {
      setTimeline((prev) => {
        const rest: TimelineItem[] = [];
        let singleton: CommandResultTimelineItem | null = null;
        for (const item of prev) {
          if (item.type === 'command_result' && item.id === existing.itemId) {
            singleton = {
              ...item,
              values: params.values,
              text: params.output.text,
              web: params.output.web,
              clientView: params.output.clientView,
              timelineSingletonKey: key,
            };

            continue;
          }

          rest.push(item);
        }

        return singleton ? [...rest, singleton] : prev;
      });

      activateSingleTaskbarKey(key, existing.itemId, params.visible);

      if (!dockVisible() && !webNodeHasScrollTarget(params.output.web?.tree)) {
        scrollTimelineToBottomSoon();
      }

      return;
    }

    const itemId = createId();

    setTimeline((prev) => [
      ...prev,
      {
        id: itemId,
        type: 'command_result',
        command: params.command,
        subcommand: params.subcommand,
        subcommandTag: params.subcommand,
        values: params.values,
        text: params.output.text,
        web: params.output.web,
        clientView: params.output.clientView,
        timelineSingletonKey: key,
      },
    ]);

    activateSingleTaskbarKey(key, itemId, params.visible);

    if (!dockVisible() && !webNodeHasScrollTarget(params.output.web?.tree)) {
      scrollTimelineToBottomSoon();
    }
  }

  function closeTaskbarWidget(command: string, subcommand: string): void {
    const key = taskbarDockKey(command, subcommand);
    const existing = taskbarSingletonByKey()[key];

    setWidgetOpenOrder((order) => order.filter((entry) => entry !== key));

    setTaskbarSingletonByKey((prev) => {
      const next = { ...prev };
      delete next[key];

      return next;
    });

    collapseDockWidget(key);

    removeDockWidgetItem(key);

    if (!existing) {
      return;
    }

    widgetScrollByItem.delete(existing.itemId);
    widgetRestoreTargetByItem.delete(existing.itemId);
    clearTreeItemExpandedStateForScope(existing.itemId);
    setTimeline((prev) => prev.filter((item) => item.id !== existing.itemId));
  }

  function openLayoutSettings(): void {
    setTimeline((prev) => {
      const existing = prev.find(
        (item) =>
          item.type === 'layout_settings' &&
          item.id === LAYOUT_SETTINGS_TIMELINE_ID,
      );

      if (existing) {
        return [
          ...prev.filter((item) => item.id !== LAYOUT_SETTINGS_TIMELINE_ID),
          existing,
        ];
      }

      return [
        ...prev,
        {
          id: LAYOUT_SETTINGS_TIMELINE_ID,
          type: 'layout_settings',
        },
      ];
    });

    scrollTimelineToBottomSoon();
  }

  function updateLayoutPrefs(
    updater: (prefs: LayoutPrefs) => LayoutPrefs,
  ): void {
    setLayoutPrefs((prev) => {
      const next = updater(prev);

      return {
        dockPosition: next.dockPosition,
        dockResizable: next.dockResizable,
        dockWidthPx: clampDockWidth(next.dockWidthPx),
        dockExpandedLimit: Math.max(0, Math.floor(next.dockExpandedLimit)),
        composerHeightPx:
          next.composerHeightPx === null
            ? null
            : clampComposerHeight(next.composerHeightPx),
      };
    });
  }

  function limitExpandedDockWidgetKeys(keys: string[]): string[] {
    const limit = layoutPrefs().dockExpandedLimit;

    return limit === 0 ? keys : keys.slice(-limit);
  }

  function expandDockWidget(key: string): void {
    setExpandedDockWidgetKeys((keys) =>
      limitExpandedDockWidgetKeys([
        ...keys.filter((entry) => entry !== key),
        key,
      ]),
    );
  }

  function collapseDockWidget(key: string): void {
    setExpandedDockWidgetKeys((keys) => keys.filter((entry) => entry !== key));
  }

  function toggleExpandedDockWidget(key: string): void {
    if (expandedDockWidgetKeys().includes(key)) {
      collapseDockWidget(key);

      return;
    }

    expandDockWidget(key);
  }

  async function toggleTaskbarWidget(widget: {
    command: string;
    subcommand: string;
    label: string;
  }): Promise<void> {
    const key = taskbarDockKey(widget.command, widget.subcommand);

    if (canStorySandboxHandleCommand(widget.command, widget.subcommand)) {
      if (dockVisible()) {
        const existing = taskbarSingletonByKey()[key];

        if (existing) {
          setTaskbarSingletonByKey((prev) => ({
            ...prev,
            [key]: { ...existing, visible: true },
          }));

          toggleExpandedDockWidget(key);

          emitStoryWidgetOpened({
            type: 'widget_opened',
            command: widget.command,
            subcommand: widget.subcommand,
          });

          return;
        }
      }

      setTaskbarSingletonByKey((prev) => {
        const rest = { ...prev };
        delete rest[key];

        return rest;
      });

      setWidgetOpenOrder((order) => order.filter((entry) => entry !== key));

      removeDockWidgetItem(key);

      setTimeline((prev) =>
        prev.filter(
          (item) =>
            item.type !== 'command_result' || item.timelineSingletonKey !== key,
        ),
      );

      const commandDetail = await ensureCommandDetail(widget.command);

      const subcommand = commandDetail?.subcommands.find(
        (entry) => entry.name === widget.subcommand,
      );

      if (!subcommand) {
        appendSystemMessage(
          `Unable to open /${widget.command} ${widget.subcommand} taskbar widget.`,
        );

        return;
      }

      await runCommand(widget.command, subcommand, defaultPayload(subcommand));

      emitStoryWidgetOpened({
        type: 'widget_opened',
        command: widget.command,
        subcommand: widget.subcommand,
      });

      return;
    }

    const existing = taskbarSingletonByKey()[key];

    const hasTimelineItem =
      existing !== undefined && hasTaskbarItem(key, existing);

    if (existing && !hasTimelineItem) {
      setWidgetOpenOrder((order) => order.filter((entry) => entry !== key));

      setTaskbarSingletonByKey((prev) => {
        const rest = { ...prev };
        delete rest[key];

        return rest;
      });

      removeDockWidgetItem(key);
    }

    if (existing && hasTimelineItem) {
      if (dockVisible()) {
        setTaskbarSingletonByKey((prev) => ({
          ...prev,
          [key]: { ...existing, visible: true },
        }));

        toggleExpandedDockWidget(key);

        emitStoryWidgetOpened({
          type: 'widget_opened',
          command: widget.command,
          subcommand: widget.subcommand,
        });

        return;
      }

      const nextVisible = !existing.visible;

      if (nextVisible) {
        setTimeline((prev) => {
          const rest: TimelineItem[] = [];
          let singleton: Extract<
            TimelineItem,
            { type: 'command_result' }
          > | null = null;
          for (const item of prev) {
            if (item.type === 'command_result' && item.id === existing.itemId) {
              singleton = item;
              continue;
            }

            rest.push(item);
          }

          return singleton ? [...rest, singleton] : prev;
        });

        scrollTimelineToBottomSoon();
      }

      activateSingleTaskbarKey(key, existing.itemId, nextVisible);

      if (nextVisible) {
        emitStoryWidgetOpened({
          type: 'widget_opened',
          command: widget.command,
          subcommand: widget.subcommand,
        });
      }

      return;
    }

    const commandDetail = await ensureCommandDetail(widget.command);

    const subcommand = commandDetail?.subcommands.find(
      (entry) => entry.name === widget.subcommand,
    );

    if (!subcommand) {
      appendSystemMessage(
        `Unable to open /${widget.command} ${widget.subcommand} taskbar widget.`,
      );

      return;
    }

    await runCommand(widget.command, subcommand, defaultPayload(subcommand));

    emitStoryWidgetOpened({
      type: 'widget_opened',
      command: widget.command,
      subcommand: widget.subcommand,
    });
  }

  async function openHeaderWidget(widget: HeaderWidget): Promise<void> {
    if (
      widget.surface === 'timeline_singleton' ||
      (dockVisible() && isDockRoutedWidget(widget))
    ) {
      await openTaskbarWidgetForStory(widget);

      return;
    }

    openChromeWidget({
      command: widget.command,
      subcommand: widget.subcommand,
      title: widget.modalTitle,
      iconUrl: resolveWidgetIconUrl(widget),
    });

    emitStoryWidgetOpened({
      type: 'widget_opened',
      command: widget.command,
      subcommand: widget.subcommand,
    });
  }

  async function refreshComposerAiState(): Promise<void> {
    if (auth.authState().status !== 'connected' || !wsConnected()) {
      setComposerAiState(null);

      return;
    }

    requestComposerAiState();
  }

  async function refreshCoreUpdateState(): Promise<void> {
    if (auth.authState().status !== 'connected') {
      setCoreUpdateAvailable(false);

      return;
    }

    try {
      const result = await fetchJson<CoreUpdateResponse>('/api/core-update');
      setCoreUpdateAvailable(result.update?.state === 'available');
    } catch {
      setCoreUpdateAvailable(false);
    }
  }

  function controlQueue(input: QueueActionInput): Promise<boolean> {
    const sessionId = timelineId();

    if (!sessionId || !wsConnected()) {
      return Promise.resolve(false);
    }

    const requestId = createId();

    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        pendingRequests.delete(requestId);
        requestComposerAiState();
        resolve(false);
      }, 10_000);

      const finish = (success: boolean): void => {
        window.clearTimeout(timer);
        resolve(success);
      };

      pendingRequests.set(requestId, {
        onDone: () => finish(true),
        onError: () => finish(false),
      });

      try {
        sendSocketMessage({
          type: 'session_queue_action',
          requestId,
          sessionId,
          ...input,
        });
      } catch (error) {
        pendingRequests.delete(requestId);

        appendSystemMessage(
          error instanceof Error ? error.message : String(error),
        );

        finish(false);
      }
    });
  }

  function compactCurrentSession(): void {
    if (!wsConnected()) {
      appendSystemMessage('Connect WebSocket first.');

      return;
    }

    if (compactSessionRequestId() !== null) {
      appendSystemMessage('Session compaction is already running.');

      return;
    }

    const requestId = createId();
    const sessionId = timelineId();

    if (!sessionId) {
      return;
    }

    setCompactSessionRequestId(requestId);
    setCompactSessionId(sessionId);
    appendSystemMessage('------ Compacting -------');

    pendingRequests.set(requestId, {
      onCommandResult: (message) => {
        if (timelineId() === sessionId && typeof message.output === 'string') {
          appendSystemMessage(message.output);
        }
      },
      onDone: () => {
        setCompactSessionRequestId(null);
        setCompactSessionId(null);
        requestComposerAiState();
      },
      onError: (message) => {
        setCompactSessionRequestId(null);
        setCompactSessionId(null);

        if (timelineId() === sessionId) {
          appendSystemMessage(`Compaction failed: ${message.message}`);
        }
      },
    });

    sendSocketMessage({
      type: 'compact_session',
      requestId,
      sessionId,
    });
  }

  async function createNewSessionFromComposerMenu(): Promise<void> {
    setPersistedChatRunStatus('idle');

    const commandDetail = await ensureCommandDetail('session');

    const subcommand = commandDetail?.subcommands.find(
      (entry) => entry.name === 'new',
    );

    if (!subcommand) {
      appendSystemMessage('Unable to create a new session.');

      return;
    }

    await runCommand('session', subcommand, defaultPayload(subcommand));
  }

  const [removingRecentSession, setRemovingRecentSession] = createSignal(false);

  createEffect(() => {
    if (!wsConnected()) {
      setRemovingRecentSession(false);
    }
  });

  function removeCurrentSessionFromRecents(sessionId: string): void {
    if (
      !wsConnected() ||
      timelineId() !== sessionId ||
      removingRecentSession()
    ) {
      return;
    }

    const requestId = createId();
    setRemovingRecentSession(true);

    pendingRequests.set(requestId, {
      onDone: ({ nextSessionId }) => {
        setRemovingRecentSession(false);

        requestComposerAiState(
          timelineId() === sessionId && nextSessionId
            ? { sessionId: nextSessionId }
            : 'current',
        );
      },
      onError: (message) => {
        setRemovingRecentSession(false);

        appendSystemMessage(
          `Could not remove session from recents: ${message.message}`,
        );
      },
    });

    try {
      sendSocketMessage({
        type: 'hide_session_from_recents',
        requestId,
        sessionId,
      });
    } catch (error) {
      pendingRequests.delete(requestId);
      setRemovingRecentSession(false);

      appendSystemMessage(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  function renameCurrentSession(title: string): void {
    const sessionId = timelineId();

    if (!sessionId) {
      return;
    }

    const requestId = createId();

    pendingRequests.set(requestId, {
      onDone: () => requestComposerAiState(),
      onError: (message) =>
        appendSystemMessage(`Could not rename session: ${message.message}`),
    });

    try {
      sendSocketMessage({
        type: 'rename_session',
        requestId,
        sessionId,
        title,
      });
    } catch (error) {
      pendingRequests.delete(requestId);

      appendSystemMessage(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  function saveTimelineFormBridge(
    item: Extract<TimelineItem, { type: 'command_form' }>,
  ): void {
    saveTimelineForm(item);
  }

  const {
    closeChromeModal,
    openChromeWidget,
    runCommand,
    runJsonCommand,
    runJsonCommandOutput,
    runWebAction,
  } = useCommands({
    authStatus: () =>
      companionReady() ? 'connected' : auth.authState().status,
    currentUserPubkey: () => {
      const state = auth.authState();

      return state.status === 'connected' ? state.pubkey : null;
    },
    wsConnected,
    timelineId,
    pendingPromptRequestId,
    sessionViewGeneration: () => widgetLayoutGeneration,
    setPendingPromptRequestId,
    setPromptForSession,
    setComposerText,
    chromePromptSession: chrome.chromePromptSession,
    setChromePromptSession: chrome.setChromePromptSession,
    chromeModal: chrome.chromeModal,
    setChromeModal: chrome.setChromeModal,
    setChromeLoading: chrome.setChromeLoading,
    setChromeError: chrome.setChromeError,
    setChromeText: chrome.setChromeText,
    setChromeWeb: chrome.setChromeWeb,
    setTimeline,
    setComposerAiState,
    appendSystemMessage,
    openNostrSearchRelays: () => setNostrSearchRelaysOpen(true),
    signEvent: auth.signEvent,
    nip44DecryptSelf: auth.nip44DecryptSelf,
    createId,
    requestComposerAiState,
    refreshCoreUpdateState,
    beginWebUiBusy,
    beginWebEntityPending,
    endWebEntityPending,
    endWebUiBusy,
    pendingRequests,
    sendSocketMessage,
    runOpenCommandFormFromWebCommand: (action) =>
      openCommandFormFromWebCommand(action),
    isTaskbarSubcommand,
    onOpenTaskbar: isAndroidCompanion ? openCompanionDock : null,
    getTaskbarDockValues,
    setTaskbarDockResult,
  });

  closeChromeModalRef = closeChromeModal;

  createEffect(() => {
    const sessionId = timelineId();

    if (!wsConnected() || loadingCommands()) {
      return;
    }

    const catalog = new Map(
      commands().map((command) => [command.name, command.subcommands]),
    );

    const findSubcommand = (command: string, subcommand: string) =>
      catalog.get(command)?.find((entry) => entry.name === subcommand);

    if (pendingModalRestore?.sessionId === sessionId) {
      const { modal } = pendingModalRestore;
      pendingModalRestore = null;

      if (
        !chrome.chromeModal() &&
        findSubcommand(modal.command, modal.subcommand)?.webSessionRestore
      ) {
        openChromeWidget(modal, true);
      }
    }

    const restored = restoredWidgetItems();
    const generation = widgetLayoutGeneration;

    if (restored.length === 0) {
      return;
    }

    setRestoredWidgetItems([]);

    for (const item of restored) {
      const restoreTarget = widgetRestoreTargetByItem.get(item.id);
      const targetCommand = restoreTarget?.command ?? item.command;
      const targetSubcommand = restoreTarget?.subcommand ?? item.subcommand;
      const subcommand = findSubcommand(targetCommand, targetSubcommand);
      const key = item.timelineSingletonKey;

      if (key === undefined) {
        continue;
      }

      const current = () =>
        dockWidgetItemsByKey()[key] ??
        timeline().find((entry) => entry.id === item.id);

      if (current() !== item) {
        continue;
      }

      const replaceRestoredItem = (next: SessionWidgetItem): void => {
        if (generation !== widgetLayoutGeneration || current() !== item) {
          return;
        }

        if (next.web !== null) {
          widgetRestoreTargetByItem.delete(item.id);
        }

        if (dockWidgetItemsByKey()[key] === item) {
          setDockWidgetItemsByKey((items) => ({ ...items, [key]: next }));
        } else {
          replaceTimelineItem(next);
        }
      };

      if (!subcommand) {
        replaceRestoredItem({
          ...item,
          web: null,
          clientView: null,
          text: 'This app is no longer available.',
        });

        continue;
      }

      if (!subcommand.webSessionRestore) {
        continue;
      }

      const requestId = createId();
      const payload = item.web?.sessionRestorePayload ?? item.values;

      const unavailable = (text: string) =>
        replaceRestoredItem({
          ...item,
          values: payload,
          web: null,
          clientView: null,
          text,
        });

      pendingRequests.set(requestId, {
        recordInTimeline: false,
        onCommandResult: (message) => {
          const { web, text, clientView } = splitCommandOutput(message.output);

          replaceRestoredItem({
            ...item,
            values: payload,
            web,
            text,
            clientView,
          });
        },
        onError: (message) => unavailable(message.message),
      });

      try {
        sendSocketMessage({
          type: 'run_command',
          requestId,
          timelineId: sessionId,
          command: targetCommand,
          subcommand: targetSubcommand,
          payload,
          recordInTimeline: false,
          restoreView: true,
        });
      } catch {
        pendingRequests.delete(requestId);

        unavailable(
          'Could not restore this app. Close and reopen it to try again.',
        );
      }
    }
  });

  const resolveCommandDetail = (name: string) =>
    resolveCommandDetailFromCatalog(commands, name);

  const ensureCommandDetail = (name: string) =>
    ensureCommandDetailFromCatalog(commands, name);

  const {
    deleteTimelineItem,
    repeatTimelineSubcommand,
    replaceCommandResultWeb: replaceTimelineCommandResultWeb,
    saveTimelineForm,
    submitForm,
    updateFormValue,
  } = useTimeline({
    timeline,
    timelineId,
    setTimeline,
    pendingPromptRequestId,
    setPendingPromptRequestId,
    setActiveFormId,
    createId,
    pendingRequests,
    sendSocketMessage,
    runCommand,
    defaultPayload,
    resolveCommandDetail,
  });

  function replaceCommandResultWeb(
    itemId: string,
    web: import('@src/web/ui-schema').WebNodeRoot,
  ): void {
    let replacedDockItem = false;

    setDockWidgetItemsByKey((prev) => {
      let changed = false;
      const next = { ...prev };

      for (const [key, item] of Object.entries(next)) {
        if (item.id !== itemId) {
          continue;
        }

        next[key] = { ...item, web, text: null };
        changed = true;
        replacedDockItem = true;
      }

      return changed ? next : prev;
    });

    if (!replacedDockItem) {
      replaceTimelineCommandResultWeb(itemId, web);
    }
  }

  function replaceTimelineItem(item: TimelineItem): void {
    setTimeline((prev) =>
      prev.map((entry) => (entry.id === item.id ? item : entry)),
    );
  }

  const palette = usePalette({
    commands,
    setComposerText,
    ensureCommandDetail,
    matchesCommandToken,
    scoreCommandMatch,
    getSubcommandQueryFromPalette,
    scoreSubcommandMatch,
    payloadFromPathTokens,
    openSubcommand: (...args) => openSubcommand(...args),
  });

  const {
    closePalette,
    openPalette,
    openPaletteForCommand,
    paletteOpen,
    selectedCommand,
  } = palette;

  function openSupportChat(): void {
    if (isAndroidCompanion) {
      window.open(supportChatUrl, '_blank', 'noopener,noreferrer');
    } else {
      setSupportOpen(true);
    }
  }

  const { chooseSubcommand, openCommandFormFromWebCommand, openSubcommand } =
    useCommandForms({
      selectedCommand,
      setTimeline,
      setComposerText,
      setActiveFormId,
      appendSystemMessage,
      createId,
      closePalette,
      runCommand,
      openChromeWidget: (modal) => {
        if (modal.command === 'support' && modal.subcommand === 'chat') {
          openSupportChat();
        } else {
          openChromeWidget(modal);
        }
      },
      openBtwModal,
      resolveWidgetIconUrl,
      saveTimelineForm: saveTimelineFormBridge,
      defaultPayload,
      mergeCommandPayload,
      hasMissingRequiredInputs,
      ensureCommandDetail,
    });

  async function restartBotFromAccountMenu(): Promise<void> {
    try {
      const detail = await ensureCommandDetail('bot');

      const subcommand = detail.subcommands.find(
        (entry) =>
          entry.name === 'restart' || entry.aliases.includes('restart'),
      );

      if (!subcommand) {
        throw new Error('Unknown subcommand: restart');
      }

      await runCommand('bot', subcommand, defaultPayload(subcommand));
    } catch (err) {
      appendSystemMessage(err instanceof Error ? err.message : String(err));
    }
  }

  const { submitComposer, useComposerFocus } = useComposer({
    composerText,
    pendingPromptRequestId,
    hasPendingRequest: (requestId) => pendingRequests.has(requestId),
    setComposerText,
    setPendingPromptRequestId,
    appendSystemMessage,
    chat,
    chrome,
    palette,
    ensureCommandDetail,
    openSubcommand: (...args) => openSubcommand(...args),
    payloadFromPathTokens,
  });

  const composerUpload = useComposerUpload({
    textareaRef: () => composerInputEl,
    composerText,
    setComposerText,
    wsConnected,
    pendingRequests,
    sendSocketMessage,
    createId,
    timelineId,
    appendSystemMessage,
  });

  useComposerFocus({
    blocked: () =>
      isWebDemoMode() ||
      touchPrimaryInput() ||
      paletteOpen() ||
      universalSearchOpen() ||
      supportOpen() ||
      activeFormId() !== null ||
      headerMenusOpen(),
    focusInput: () => composerInputEl?.focus(),
  });

  useSocketLifecycle();

  createEffect(
    on(chatRunStatusScope, (scope) => {
      setChatRunStatus(readChatRunStatus(scope));
    }),
  );

  let previousTimelineLength = 0;

  createEffect(
    on(timeline, (items) => {
      const length = items.length;
      const grew = length > previousTimelineLength;
      previousTimelineLength = length;

      if (appendingTimelineCatchUp) {
        // Background catch-up must not move the viewport or hide live widgets.
        return;
      }

      const lastItem = items.at(-1);

      const lastItemHasScrollTarget =
        lastItem?.type === 'command_result' &&
        webNodeHasScrollTarget(lastItem.web?.tree);

      if (
        !timelineScrolledAwayFromBottom() &&
        pendingUnreadFocusSessionId === null &&
        !lastItemHasScrollTarget
      ) {
        scrollTimelineToBottomSoon();
      }

      if (!grew || restoringWidgetLayout || appendingSessionHistory) {
        return;
      }

      hideAllTaskbarPanels();
    }),
  );

  createEffect(
    on(timeline, () => {
      scheduleTimelineBottomFadeUpdate();
    }),
  );

  createEffect(() => {
    window.localStorage.setItem(
      DESKTOP_LAYOUT_STORAGE_KEY,
      JSON.stringify(layoutPrefs()),
    );
  });

  createEffect(() => {
    const key = expandedDockWidgetKeys().at(-1) ?? null;

    if (
      !key ||
      !dockVisible() ||
      isEmbeddedWebDemoMode() ||
      (isAndroidCompanion && !untrack(companionDockOpen))
    ) {
      return;
    }

    requestAnimationFrame(() => {
      const el = dockCardElements.get(key);

      if (!el || (isAndroidCompanion && !companionDockOpen())) {
        return;
      }

      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      el.focus({ preventScroll: true });
    });
  });

  createEffect(() => {
    const limitedKeys = limitExpandedDockWidgetKeys(expandedDockWidgetKeys());

    if (limitedKeys.length !== expandedDockWidgetKeys().length) {
      setExpandedDockWidgetKeys(limitedKeys);
    }
  });

  createEffect(() => {
    if (
      !widgetQuery ||
      !wsConnected() ||
      loadingCommands() ||
      !desktopLayoutReady()
    ) {
      return;
    }

    const widget = resolveQueryWidget(widgetQuery);

    if (!widget) {
      return;
    }

    const key = taskbarDockKey(widget.command, widget.subcommand);

    if (queryWidgetOpenedKey() === key) {
      return;
    }

    setQueryWidgetOpenedKey(key);
    void openHeaderWidget(widget);
  });

  createEffect(() => {
    if (
      !storyQuery ||
      !wsConnected() ||
      loadingCommands() ||
      !desktopLayoutReady()
    ) {
      return;
    }

    if (queryStoryStartedKey() === storyQuery) {
      return;
    }

    setQueryStoryStartedKey(storyQuery);

    void (async () => {
      const command = await ensureCommandDetail('story');

      const subcommand = command?.subcommands.find(
        (entry) => entry.name === 'start',
      );

      if (!subcommand) {
        appendSystemMessage(`Unable to start story: ${storyQuery}`);

        return;
      }

      await runCommand('story', subcommand, {
        arguments: { id: storyQuery },
        options: {},
      });
    })();
  });

  onMount(() => {
    if (isAndroidCompanion) {
      onCleanup(
        onCompanionBack(() => {
          if (companionDockOpen()) {
            closeCompanionDock();
          } else {
            openCompanionDock();
          }
        }),
      );
    }

    const desktopLayoutQuery = window.matchMedia('(min-width: 900px)');
    const touchPrimaryQuery = window.matchMedia('(pointer: coarse)');

    const updateDesktopLayoutEnabled = () => {
      setDesktopLayoutEnabled(desktopLayoutQuery.matches);
    };

    const updateTouchPrimaryInput = () => {
      setTouchPrimaryInput(touchPrimaryQuery.matches);
    };

    updateDesktopLayoutEnabled();
    updateTouchPrimaryInput();
    setDesktopLayoutReady(true);
    desktopLayoutQuery.addEventListener('change', updateDesktopLayoutEnabled);
    touchPrimaryQuery.addEventListener('change', updateTouchPrimaryInput);

    const syncVisualViewport = () => {
      const vv = window.visualViewport;
      const rootStyle = document.documentElement.style;

      if (!vv || vv.scale > 1.01 || window.innerHeight - vv.height <= 40) {
        rootStyle.removeProperty('--app-viewport-height');
        rootStyle.removeProperty('--app-viewport-offset-top');
        syncTimelineBottomOnResize();

        return;
      }

      rootStyle.setProperty(
        '--app-viewport-height',
        `${Math.round(vv.height)}px`,
      );

      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }

      const offsetTop = Math.max(0, Math.round(vv.offsetTop));

      if (offsetTop > 0) {
        rootStyle.setProperty('--app-viewport-offset-top', `${offsetTop}px`);
      } else {
        rootStyle.removeProperty('--app-viewport-offset-top');
      }

      syncTimelineBottomOnResize();
    };

    const timelineResizeObserver =
      typeof ResizeObserver !== 'undefined' && timelineEl
        ? new ResizeObserver(() => {
            syncTimelineBottomOnResize();
          })
        : null;

    if (timelineEl) {
      lastTimelineClientHeight = timelineEl.clientHeight;
      timelineResizeObserver?.observe(timelineEl);
    }

    timelineEl?.addEventListener('scroll', handleTimelineScroll, {
      passive: true,
    });

    window.addEventListener('resize', syncVisualViewport);
    window.visualViewport?.addEventListener('resize', syncVisualViewport);
    window.visualViewport?.addEventListener('scroll', syncVisualViewport);
    syncVisualViewport();

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const targetPath = event.composedPath();

      const targetIsEditable = targetPath.some(
        (target) =>
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLElement && target.isContentEditable),
      );

      if (targetIsEditable) {
        return;
      }

      event.preventDefault();
      openPalette();
    };

    const handleComposerAiStateRefreshRequest = () => {
      void refreshComposerAiState();
    };

    const flushSessionWidgetLayout = () => {
      if (widgetLayoutSaveTimer !== null) {
        window.clearTimeout(widgetLayoutSaveTimer);
        widgetLayoutSaveTimer = null;
      }

      if (timelineId()) {
        persistSessionWidgetLayout(timelineId());
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushSessionWidgetLayout();

        return;
      }

      if (
        document.visibilityState === 'visible' &&
        wsConnected() &&
        timelineId()
      ) {
        loadSessionTimeline(timelineId());
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    window.addEventListener('pagehide', flushSessionWidgetLayout);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    window.addEventListener(
      'composer-ai-state-refresh-requested',
      handleComposerAiStateRefreshRequest,
    );

    const stopStoryWalkthroughListener = onStoryWalkthroughChange((state) => {
      setStoryWalkthrough(state);
    });

    const stopStoryPassivePlaybackListener = onStoryPassivePlaybackChange(
      (state) => {
        setPassivePlayback(state);
      },
    );

    const stopStoryCloseWidgetListener = onStoryCloseWidgetRequested(
      (event) => {
        closeTaskbarWidget(event.command, event.subcommand);
      },
    );

    const stopStoryClearPromptsListener = onStoryClearPromptsRequested(() => {
      setTimeline((prev) => prev.filter((item) => item.type !== 'prompt'));
    });

    onCleanup(() => {
      if (widgetLayoutSaveTimer !== null) {
        window.clearTimeout(widgetLayoutSaveTimer);
        widgetLayoutSaveTimer = null;
      }

      if (timelineBottomFadeFrame !== null) {
        cancelAnimationFrame(timelineBottomFadeFrame);
        timelineBottomFadeFrame = null;
      }

      if (timelineBottomScrollFrame !== null) {
        cancelAnimationFrame(timelineBottomScrollFrame);
        timelineBottomScrollFrame = null;
      }

      timelineEl?.removeEventListener('scroll', handleTimelineScroll);
      timelineResizeObserver?.disconnect();

      desktopLayoutQuery.removeEventListener(
        'change',
        updateDesktopLayoutEnabled,
      );

      touchPrimaryQuery.removeEventListener('change', updateTouchPrimaryInput);

      window.removeEventListener('resize', syncVisualViewport);
      window.visualViewport?.removeEventListener('resize', syncVisualViewport);
      window.visualViewport?.removeEventListener('scroll', syncVisualViewport);
      document.documentElement.style.removeProperty('--app-viewport-height');

      document.documentElement.style.removeProperty(
        '--app-viewport-offset-top',
      );

      window.removeEventListener('keydown', handleGlobalKeyDown);
      window.removeEventListener('pagehide', flushSessionWidgetLayout);
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      window.removeEventListener(
        'composer-ai-state-refresh-requested',
        handleComposerAiStateRefreshRequest,
      );

      stopStoryWalkthroughListener();
      stopStoryPassivePlaybackListener();
      stopStoryCloseWidgetListener();
      stopStoryClearPromptsListener();
      setPassiveHoveredElement(null);
      finishDockResize();
      finishComposerResize();
      disconnectSocket();
    });
  });

  createEffect(() => {
    const playback = passivePlayback();
    queueMicrotask(movePassiveCursorToTarget);

    if (!isWebDemoMode() || !playback || playback.complete) {
      setLastPassiveActionKey(null);

      return;
    }

    const actionKey = `${playback.storyId}:${playback.stepIndex}:${JSON.stringify(playback.action)}`;

    if (lastPassiveActionKey() === actionKey) {
      return;
    }

    setLastPassiveActionKey(actionKey);

    passiveActionQueue = passiveActionQueue
      .then(() => executePassivePlaybackAction(playback))
      .catch(() => undefined);

    void passiveActionQueue;
  });

  createEffect(() => {
    const status = auth.authState().status;

    if (status !== 'connected' || !wsConnected()) {
      setCoreUpdateAvailable(false);

      return;
    }

    void refreshComposerAiState();
    void refreshCoreUpdateState();
  });

  createEffect(() => {
    setTaskbarSingletonByKey((prev) => {
      const liveIds = new Set(
        [
          ...timeline().filter((item) => item.type === 'command_result'),
          ...Object.values(dockWidgetItemsByKey()),
        ].map((item) => item.id),
      );

      let changed = false;
      const next: Record<string, SingletonWidgetEntry> = {};
      for (const [key, entry] of Object.entries(prev)) {
        if (liveIds.has(entry.itemId)) {
          next[key] = entry;
        } else {
          changed = true;

          collapseDockWidget(key);
        }
      }

      if (changed) {
        setWidgetOpenOrder((order) => order.filter((key) => key in next));
      }

      return changed ? next : prev;
    });
  });

  async function onEnablePush(): Promise<void> {
    setPushBusy(true);

    try {
      const result = await registerWebPushNotifications();

      if (result.status === 'ok') {
        appendSystemMessage(
          'Push: subscribed. Alerts use the browser push service (not the WebSocket). If nothing shows, run the bot with DEBUG=1 and send a test DM — check terminal for “Web push”.',
        );
      } else if (result.status === 'disabled') {
        appendSystemMessage(
          'Push: server VAPID not configured (set BOT_WEB_PUSH_PUBLIC_KEY, BOT_WEB_PUSH_PRIVATE_KEY, BOT_WEB_PUSH_SUBJECT on the bot).',
        );
      } else if (result.status === 'denied') {
        appendSystemMessage('Push: notification permission was denied.');
      } else if (result.status === 'unsupported') {
        appendSystemMessage('Push: not supported in this browser.');
      } else if (result.status === 'bad_payload') {
        appendSystemMessage(
          'Push: browser returned an invalid subscription object (missing endpoint or keys).',
        );
      } else if (result.stage === 'browser_push_service') {
        appendSystemMessage(
          `Push: browser push service registration failed before AppWeaver could save a subscription — ${result.message}. No /api/push/subscribe request is expected for this failure; check browser notification/site settings and whether this desktop browser supports Web Push with its push service.`,
        );
      } else if (result.stage === 'save_subscription') {
        appendSystemMessage(
          `Push: failed while saving the browser subscription — ${result.message}. Open DevTools → Network, find POST /api/push/subscribe (NIP-98 must be 200).`,
        );
      } else {
        appendSystemMessage(
          `Push: failed during ${result.stage} — ${result.message}.`,
        );
      }
    } catch (err) {
      appendSystemMessage(
        `Push: registration failed unexpectedly — ${err instanceof Error ? err.message : String(err)}.`,
      );
    } finally {
      setPushBusy(false);
    }
  }

  async function onEnablePiperTts(auto: boolean = false): Promise<void> {
    if (piperTtsBusy()) {
      return;
    }

    setPiperTtsBusy(true);

    try {
      if (auto) {
        appendSystemMessage(
          'Piper TTS is booting. Speech buttons will switch to Piper when ready.',
        );
      }

      await preparePiperTts();
      setPiperTtsEnabled(true);
      appendSystemMessage('Piper TTS is ready. Speech buttons will use Piper.');
    } catch (err) {
      appendSystemMessage(
        `Piper TTS failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setPiperTtsBusy(false);
    }
  }

  onMount(() => {
    if (isWebDemoMode() || isAndroidCompanion) {
      return;
    }

    if (isPiperTtsEnabled()) {
      setPiperTtsEnabled(true);

      return;
    }

    if (window.sessionStorage.getItem(PIPER_TTS_AUTO_ATTEMPTED_KEY) === '1') {
      return;
    }

    window.sessionStorage.setItem(PIPER_TTS_AUTO_ATTEMPTED_KEY, '1');
    void onEnablePiperTts(true);
  });

  let companionPiperAttempted = false;

  createEffect(() => {
    if (
      isAndroidCompanion &&
      companionPiperBridge() &&
      companionReady() &&
      wsConnected() &&
      !companionPiperAttempted
    ) {
      companionPiperAttempted = true;

      untrack(() => {
        if (!isPiperTtsEnabled()) {
          void onEnablePiperTts(true);
        }
      });
    }
  });

  createEffect(() => {
    const widgets: Array<{ command: string; subcommand: string }> = [];
    const modal = chrome.chromeModal();

    if (modal) {
      widgets.push({ command: modal.command, subcommand: modal.subcommand });
    }

    for (const widget of taskbarWidgets()) {
      if (isStoryWidgetCurrentlyOpen(widget)) {
        widgets.push({
          command: widget.command,
          subcommand: widget.subcommand,
        });
      }
    }

    setStoryOpenWidgets(widgets);
  });

  return (
    <div
      class="app-shell"
      data-demo-mode={isWebDemoMode() ? 'true' : undefined}
      data-capture={isCaptureMode ? 'true' : undefined}
      data-web-ui-busy-digest={webUiBusyDigest()}
      style={`--desktop-dock-width:${layoutPrefs().dockWidthPx}px`}
    >
      <div
        class="workspace-shell"
        classList={{
          'workspace-shell--dock-left':
            !isAndroidCompanion && layoutPrefs().dockPosition === 'left',
          'workspace-shell--dock-right':
            !isAndroidCompanion && layoutPrefs().dockPosition === 'right',
          'workspace-shell--dock-hidden':
            isAndroidCompanion || layoutPrefs().dockPosition === 'hidden',
        }}
      >
        <Show when={dockVisible()}>
          <SingletonDock
            overlay={
              isAndroidCompanion
                ? { open: companionDockOpen(), close: closeCompanionDock }
                : null
            }
            dockButtonWidgets={dockButtonWidgets}
            emptyStateApps={emptyDockInstaller() ? essentialDockApps : null}
            onBrowseApps={(repo) => void openDockInstaller(repo)}
            dockedWidgetCards={dockedWidgetCards}
            taskbarSingletonByKey={taskbarSingletonByKey}
            expandedDockWidgetKeys={expandedDockWidgetKeys}
            wsConnected={wsConnected}
            currentUserPubkey={() => {
              const state = auth.authState();

              return state.status === 'connected' ? state.pubkey : null;
            }}
            dockResizable={() =>
              !isAndroidCompanion && layoutPrefs().dockResizable
            }
            taskbarDockKey={taskbarDockKey}
            onToggleTaskbarWidget={(widget) => void toggleTaskbarWidget(widget)}
            onDockCardElement={(key, el) => {
              dockCardElements.set(key, el);
            }}
            scrollPositions={widgetScrollByItem}
            onOpenCommand={(command) => void openPaletteForCommand(command)}
            onRepeatSubcommand={(item) => void repeatTimelineSubcommand(item)}
            onCloseTaskbarWidget={closeTaskbarWidget}
            onReplaceCommandWeb={replaceCommandResultWeb}
            isWebUiBusy={isWebUiBusyFor}
            getWebEntityPending={getWebEntityPendingFor}
            onRunWebAction={runWebAction}
            onFileSuggestionInput={handleWebFileSuggestionInput}
            onRunJsonCommand={runJsonCommand}
            onAppendSystem={appendSystemMessage}
            onToggleExpandedDockWidget={toggleExpandedDockWidget}
            onExpandDockWidget={expandDockWidget}
            onCollapseDockWidget={collapseDockWidget}
            onStartDockResize={startDockResize}
          />
        </Show>
        <div class="workspace-main" inert={companionDockOpen()}>
          <HeaderChrome
            widgets={visibleHeaderChromeWidgets}
            rightWidgets={rightChromeWidgets}
            isWidgetActive={isHeaderWidgetActive}
            wsConnected={wsConnected}
            isConnected={isConnected}
            isDisconnected={isDisconnected}
            connectLabel={connectLabel}
            manageTitle={manageTitle}
            pushBusy={pushBusy}
            piperTtsBusy={piperTtsBusy}
            piperTtsEnabled={piperTtsEnabled}
            hasCoreUpdate={coreUpdateAvailable}
            onWidgetElement={(widget, el) => {
              const key = storyTargetHeaderWidgetKey(
                widget.command,
                widget.subcommand,
              );

              if (el) {
                headerWidgetTargets.set(key, el);
              } else {
                headerWidgetTargets.delete(key);
              }
            }}
            onOpenWidget={(w) => {
              if (w.surface === 'timeline_singleton') {
                void toggleTaskbarWidget(w);

                return;
              }

              void openHeaderWidget(w);
            }}
            onConnect={handleConnectMenuClick}
            onLogout={() => auth.logout()}
            onEnablePush={() => {
              void onEnablePush();
            }}
            onEnablePiperTts={() => {
              void onEnablePiperTts();
            }}
            onOpenNostrSearchRelays={() => setNostrSearchRelaysOpen(true)}
            onOpenSearch={() => setUniversalSearchOpen(true)}
            onOpenWidgetDock={
              isAndroidCompanion ? openCompanionDock : undefined
            }
            notifications={
              notificationInbox() && wsConnected()
                ? {
                    count: notificationInbox()?.count ?? 0,
                    open: () => setNotificationsOpen(true),
                  }
                : undefined
            }
            onOpenAndroid={
              !isWebDemoMode() &&
              !import.meta.env.VITE_APPWEAVER_ANDROID_COMPANION
                ? () => setAndroidAppOpen(true)
                : undefined
            }
            onOpenFipsConnection={
              isAndroidCompanion ? () => setFipsCardOpen(true) : undefined
            }
            onOpenSupport={openSupportChat}
            onOpenLayoutSettings={
              !isAndroidCompanion && desktopLayoutEnabled()
                ? openLayoutSettings
                : undefined
            }
            onRestartBot={() => {
              void restartBotFromAccountMenu();
            }}
            onAnyMenuOpenChange={setHeaderMenusOpen}
          />
          <Show when={androidAppOpen()}>
            <AndroidAppModal
              close={() => setAndroidAppOpen(false)}
              token={auth.getNip98Token}
            />
          </Show>
          <main
            class="chat-shell"
            classList={{ 'chat-shell--connection-card': fipsCardOpen() }}
            ref={(el) => {
              chatShellEl = el;
            }}
            style={
              layoutPrefs().composerHeightPx !== null
                ? `--composer-shell-height:clamp(${MIN_COMPOSER_HEIGHT_PX}px, ${layoutPrefs().composerHeightPx}px, calc(100% - ${COMPOSER_RESIZER_HEIGHT_PX + MIN_TIMELINE_HEIGHT_PX}px))`
                : undefined
            }
          >
            <TimelineView
              activeFormId={activeFormId()}
              timeline={timeline()}
              firstUnreadId={firstUnreadId()}
              showBottomFade={timelineScrolledAwayFromBottom()}
              isTimelineItemHidden={isTimelineCommandResultHidden}
              setTimelineRef={(el) => {
                timelineEl = el;
              }}
              onOpenCommand={(command) => void openPaletteForCommand(command)}
              onRepeatSubcommand={(item) => void repeatTimelineSubcommand(item)}
              onDeleteTimelineItem={deleteTimelineItem}
              onReplaceCommandWeb={replaceCommandResultWeb}
              onAppendSystem={appendSystemMessage}
              currentUserPubkey={(() => {
                const state = auth.authState();

                return state.status === 'connected' ? state.pubkey : null;
              })()}
              isWebUiBusy={isWebUiBusyFor}
              getWebEntityPending={getWebEntityPendingFor}
              onRunWebAction={runWebAction}
              onFileSuggestionInput={handleWebFileSuggestionInput}
              onRunJsonCommand={runJsonCommand}
              onRunJsonCommandOutput={runJsonCommandOutput}
              onReplaceTimelineItem={replaceTimelineItem}
              onUpdateFormValue={updateFormValue}
              onSubmitForm={(itemId) => void submitForm(itemId)}
              layoutPrefs={layoutPrefs()}
              dockAvailable={dockVisible()}
              onUpdateLayoutPrefs={updateLayoutPrefs}
              toolInterventions={toolInterventions()}
              onResolveToolIntervention={resolveToolIntervention}
              onOpenToolInvocations={() => {
                openChromeWidget({
                  command: 'skills',
                  subcommand: 'tool-invocations',
                  title: 'AI Configuration',
                  iconUrl: SKILLS_MANAGER_ICON_URL,
                });
              }}
            />
            <Show when={fipsCardOpen()}>
              <FipsConnectionCard onDismiss={() => setFipsCardOpen(false)} />
            </Show>
            <div class="composer-queue-slot">
              <ComposerQueuePanel
                view={composerAiState()?.runControl}
                disabled={!wsConnected()}
                pauseAvailable={
                  composerAiState()?.interventionAvailable === true
                }
                onAction={controlQueue}
                onStop={() => chat.cancelChat()}
              />
            </div>
            <div
              class="composer-resizer"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize composer"
              onPointerDown={startComposerResize}
            />
            <div
              class="composer-shell"
              classList={{
                'composer-shell--resized':
                  layoutPrefs().composerHeightPx !== null,
              }}
              ref={(el) => {
                composerShellEl = el;
              }}
            >
              <Composer
                setInputRef={(el) => {
                  composerInputEl = el;
                }}
                value={composerText()}
                fillHeight={layoutPrefs().composerHeightPx !== null}
                showSendButton={true}
                enterKeyHint={touchPrimaryInput() ? 'enter' : 'send'}
                showAttachButton={composerUpload.uploadEnabled()}
                attaching={composerUpload.uploading()}
                onAttach={composerUpload.uploadFromPicker}
                onDropFiles={(files) => {
                  void composerUpload.uploadFiles(files);
                }}
                footer={
                  <div class="composer-meta">
                    <ComposerSkillsButton
                      iconUrl={SKILLS_MANAGER_ICON_URL}
                      disabled={!wsConnected()}
                      onOpen={() => {
                        openChromeWidget({
                          command: 'skills',
                          subcommand: 'manager',
                          title: 'AI Configuration',
                          iconUrl: SKILLS_MANAGER_ICON_URL,
                        });
                      }}
                    />
                    <ComposerInterventionButton
                      active={interventionMode()}
                      disabled={
                        !wsConnected() ||
                        composerAiState()?.interventionAvailable !== true
                      }
                      onToggle={toggleInterventionMode}
                    />
                    <ComposerModelOverrideButton
                      state={composerAiState()}
                      wsConnected={wsConnected()}
                      modelStateUnavailable={modelStateUnavailable()}
                      compactModelLabel={touchPrimaryInput()}
                      onRequestState={requestComposerAiState}
                      onRunWebAction={runWebAction}
                    />
                    <Show when={composerAiState() !== null}>
                      <ComposerWorkingButton
                        working={
                          agentWorking() ||
                          composerAiState()?.runControl?.phase === 'paused'
                        }
                        runStatus={chatRunStatus()}
                        onStop={() => chat.cancelChat()}
                        phase={
                          composerAiState()?.runControl?.phase ?? 'working'
                        }
                        pauseAvailable={
                          composerAiState()?.interventionAvailable === true
                        }
                        onPause={() =>
                          void controlQueue({
                            action: 'pause',
                            itemId: null,
                            content: null,
                          })
                        }
                        onContinue={() =>
                          void controlQueue({
                            action:
                              composerAiState()?.runControl?.phase === 'pausing'
                                ? 'dont_pause'
                                : 'continue',
                            itemId: null,
                            content: null,
                          })
                        }
                      />
                      <button
                        type="button"
                        class="composer-session-diff"
                        disabled={sessionDiffFiles().length === 0}
                        onClick={showSessionDiff}
                        title="Show session changes"
                      >
                        {sessionDiffSummary().fileCount} files{' '}
                        <span class="diff-card__stat diff-card__stat--add">
                          +{sessionDiffSummary().additions}
                        </span>{' '}
                        <span class="diff-card__stat diff-card__stat--del">
                          -{sessionDiffSummary().deletions}
                        </span>
                      </button>
                      <ComposerContextMenuButton
                        backend={composerAiState()!.backend}
                        currentSessionId={composerAiState()!.currentSessionId}
                        currentSessionTitle={
                          composerAiState()!.currentSessionTitle
                        }
                        recentSessions={composerAiState()!.recentSessions}
                        label={
                          formatComposerContextStats(composerAiState()) ??
                          'session'
                        }
                        estimated={
                          composerAiState()?.contextStats?.estimated ?? false
                        }
                        wsConnected={wsConnected()}
                        compacting={
                          compactSessionRequestId() !== null &&
                          compactSessionId() === timelineId()
                        }
                        sessionDiffAvailable={sessionDiffFiles().length > 0}
                        onShowSessionDiff={showSessionDiff}
                        onCompact={compactCurrentSession}
                        onOpenBtw={() => openBtwModal(null)}
                        onCreateNewSession={() => {
                          void createNewSessionFromComposerMenu();
                        }}
                        onRenameSession={renameCurrentSession}
                        removingSession={removingRecentSession()}
                        onRemoveSession={removeCurrentSessionFromRecents}
                        onSelectSession={(sessionId) =>
                          requestComposerAiState({ sessionId })
                        }
                      />
                    </Show>
                  </div>
                }
                onOpenPalette={openPalette}
                onSend={() => {
                  if (composerText().trim().length > 0) {
                    void submitComposer();
                  }

                  if (touchPrimaryInput()) {
                    composerInputEl?.blur();
                  }
                }}
                onPaste={(event) => {
                  const clipboard = event.clipboardData;

                  const filesFromList = Array.from(clipboard?.files ?? []);

                  const filesFromItems = Array.from(clipboard?.items ?? [])
                    .filter((item) => item.kind === 'file')
                    .map((item) => item.getAsFile())
                    .filter((file): file is File => file !== null);

                  const pastedFiles =
                    filesFromList.length > 0 ? filesFromList : filesFromItems;

                  if (
                    pastedFiles.length > 0 &&
                    composerUpload.uploadEnabled()
                  ) {
                    event.preventDefault();
                    void composerUpload.uploadFiles(pastedFiles);

                    return;
                  }

                  composerPasteAwaitingInput = true;
                }}
                onDrop={() => {
                  composerPasteAwaitingInput = true;
                }}
                onInput={(event) => {
                  const value = event.currentTarget.value;
                  setComposerText(value);

                  const pasted = composerPasteAwaitingInput;
                  composerPasteAwaitingInput = false;

                  if (!value.startsWith('/')) {
                    return;
                  }

                  // A pasted/dropped command stays in the composer so Enter
                  // submits it directly; only a typed '/' opens the palette.
                  if (
                    pasted ||
                    event.inputType === 'insertFromPaste' ||
                    event.inputType === 'insertFromDrop'
                  ) {
                    return;
                  }

                  const typedSlash =
                    event.data === '/' ||
                    ((event.inputType === 'insertText' ||
                      event.inputType === '') &&
                      value === '/');

                  if (typedSlash && !event.isComposing) {
                    openPalette();
                  }
                }}
                onKeyDown={(event) => {
                  if (event.defaultPrevented || touchPrimaryInput()) {
                    return;
                  }

                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.isComposing
                  ) {
                    event.preventDefault();
                    void submitComposer();
                  }
                }}
              />
              <ComposerFilePicker
                textareaRef={() => composerInputEl}
                composerText={composerText}
                setComposerText={setComposerText}
                wsConnected={wsConnected}
                pendingRequests={pendingRequests}
                sendSocketMessage={sendSocketMessage}
                createId={createId}
                timelineId={timelineId}
              />
            </div>
          </main>
        </div>
      </div>
      <PaletteView
        palette={palette}
        loadingCommands={loadingCommands()}
        notConnected={
          !companionReady() && auth.authState().status !== 'connected'
        }
        onChooseSubcommand={(subcommand) => void chooseSubcommand(subcommand)}
      />
      <Show when={supportOpen()}>
        <SupportChatModal
          close={() => setSupportOpen(false)}
          connect={isWebDemoMode() ? null : handleConnectMenuClick}
        />
      </Show>
      <ConnectOverlays auth={auth} connect={connect} />
      <ChromeOverlay
        chrome={chrome}
        onFileSuggestionInput={handleWebFileSuggestionInput}
        currentUserPubkey={(() => {
          const state = auth.authState();

          return state.status === 'connected' ? state.pubkey : null;
        })()}
        dockAvailable={dockVisible()}
        isWebUiBusy={isWebUiBusyFor}
        getWebEntityPending={getWebEntityPendingFor}
        onClose={closeChromeModal}
        onRunWebAction={runWebAction}
      />
      <Show when={webFileSuggestionInput()}>
        <ComposerFilePicker
          wsConnected={wsConnected}
          pendingRequests={pendingRequests}
          sendSocketMessage={sendSocketMessage}
          createId={createId}
          timelineId={timelineId}
          textareaRef={() => webFileSuggestionInput() ?? undefined}
          composerText={() => webFileSuggestionInput()?.value ?? ''}
          setComposerText={insertWebFileSuggestionPath}
          floating
        />
      </Show>
      <Show when={paymentRequest()} keyed>
        {(payment) => (
          <PaymentModal
            payment={payment}
            status={paymentStatus()}
            send={sendSocketMessage}
            onDismiss={() => {
              setPaymentRequest(null);
              setPaymentStatus(null);
            }}
          />
        )}
      </Show>
      <Show when={storyWalkthrough()}>
        {(walkthrough) => (
          <WalkthroughOverlay
            state={walkthrough()}
            targetEl={storyWalkthroughTargetElement()}
            onQuit={() => {
              emitStoryQuitRequested(walkthrough().storyId);
              emitStoryWalkthroughChange(null);
            }}
            onStartStory={(storyId) => {
              emitStoryWalkthroughChange(null);

              void (async () => {
                const command = await ensureCommandDetail('story');

                const subcommand = command?.subcommands.find(
                  (entry) => entry.name === 'start',
                );

                if (!subcommand) {
                  appendSystemMessage('Unable to start the next story.');

                  return;
                }

                await runCommand('story', subcommand, {
                  arguments: { id: storyId },
                  options: {},
                });
              })();
            }}
          />
        )}
      </Show>
      <style>{`
        @keyframes demo-cursor-ripple {
          0% { opacity: 0.85; transform: translate(-34%, -30%) scale(0.45); }
          100% { opacity: 0; transform: translate(-34%, -30%) scale(1.6); }
        }
      `}</style>
      <Show when={isWebDemoMode() && passiveCursor().visible}>
        <div
          style={{
            position: 'fixed',
            left: `${passiveCursor().x}px`,
            top: `${passiveCursor().y}px`,
            opacity: passiveCursor().visible ? 1 : 0,
            transform: 'translate(-20%, -12%)',
            width: '20px',
            height: '20px',
            'pointer-events': 'none',
            'z-index': 80,
            transition:
              'left 500ms ease-out, top 500ms ease-out, opacity 180ms ease-out',
          }}
          aria-hidden="true"
        >
          <Show when={passiveCursor().pressed}>
            <div
              style={{
                position: 'absolute',
                left: '0',
                top: '0',
                width: '28px',
                height: '28px',
                'border-radius': '999px',
                border: '2px solid rgba(239, 68, 68, 0.85)',
                transform: 'translate(-34%, -30%)',
                animation: 'demo-cursor-ripple 420ms ease-out 1',
              }}
            />
          </Show>
          <div
            style={{
              width: '20px',
              height: '20px',
              'clip-path':
                'polygon(0 0, 0 100%, 32% 72%, 52% 100%, 70% 90%, 50% 62%, 88% 62%)',
              background: '#ef4444',
              border: '1px solid rgba(127, 29, 29, 0.85)',
              filter:
                'drop-shadow(0 0 8px rgba(248, 113, 113, 0.85)) drop-shadow(0 8px 18px rgba(0,0,0,0.5))',
              transition: 'transform 100ms ease-out',
              transform: passiveCursor().pressed
                ? 'rotate(-18deg) scale(0.86)'
                : 'rotate(-18deg) scale(1)',
            }}
          />
        </div>
      </Show>
      <UniversalSearch
        open={universalSearchOpen}
        connected={wsConnected}
        timelineId={timelineId}
        workspace={() => composerAiState()?.workspace ?? ''}
        pendingRequests={pendingRequests}
        send={sendSocketMessage}
        onClose={() => setUniversalSearchOpen(false)}
        onOpenAddress={openResourceAddress}
      />
      <Show when={notificationsOpen() && notificationInbox()}>
        {(inbox) => (
          <NotificationInbox
            inbox={inbox()}
            currentSessionId={timelineId()}
            currentUserPubkey={(() => {
              const state = auth.authState();

              return state.status === 'connected' ? state.pubkey : null;
            })()}
            dockAvailable={dockVisible()}
            isWebUiBusy={isWebUiBusyFor}
            getWebEntityPending={getWebEntityPendingFor}
            onClose={() => setNotificationsOpen(false)}
            onLoadAddress={({ address, title, onResult, onError }) => {
              void runWebAction(
                {
                  type: 'capability',
                  operation: 'capability:v1:resource-view.open',
                  consumerAlias: 'core:search',
                  providerId: address.providerId,
                  input: {
                    resourceType: address.resourceType,
                    resourceId: address.resourceId,
                  },
                  selection: 'auto',
                  surface: address.surface ?? 'modal',
                  modalTitle: title,
                },
                {
                  onCapabilityResult: (root) => {
                    onResult(root);

                    return true;
                  },
                  onCapabilityError: onError,
                },
              );
            }}
            onRunAction={runWebAction}
            onDismiss={(id) =>
              sendSocketMessage({
                type: 'dismiss_notification',
                requestId: createId(),
                id,
              })
            }
          />
        )}
      </Show>
      <Show when={btwModal()} keyed>
        {(modal) => (
          <BtwModal
            parentSessionId={modal.parentSessionId}
            parentSessionTitle={modal.parentSessionTitle}
            initialPrompt={modal.initialPrompt}
            wsConnected={wsConnected}
            touchPrimaryInput={touchPrimaryInput}
            currentUserPubkey={() => {
              const state = auth.authState();

              return state.status === 'connected' ? state.pubkey : null;
            }}
            dockAvailable={dockVisible}
            layoutPrefs={layoutPrefs}
            onUpdateLayoutPrefs={updateLayoutPrefs}
            isWebUiBusy={isWebUiBusyFor}
            getWebEntityPending={getWebEntityPendingFor}
            pendingRequests={pendingRequests}
            sendSocketMessage={sendSocketMessage}
            createId={createId}
            permissionsBySession={agentPermissionsBySession}
            onRunWebAction={runWebAction}
            onRunJsonCommand={runJsonCommand}
            onRunJsonCommandOutput={runJsonCommandOutput}
            onForkCreated={() => requestComposerAiState()}
            onOpenSession={(sessionId) => requestComposerAiState({ sessionId })}
            onClose={() => setBtwModal(null)}
          />
        )}
      </Show>
      <Show when={nostrSearchRelaysOpen()}>
        <NostrSearchRelaysModal
          onClose={() => setNostrSearchRelaysOpen(false)}
          onStatus={appendSystemMessage}
        />
      </Show>
    </div>
  );
}
