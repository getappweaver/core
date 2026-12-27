import type { Accessor, JSX } from 'solid-js';
import { For, Show, createMemo } from 'solid-js';

import { TimelineCommandResultCard } from '../components/timeline/TimelineCommandResultCard';
import type { TimelineViewProps } from '../components/timeline/types';
import type { TimelineItem } from '../types';

import { resolveWidgetIconUrl, type WidgetIconSource } from './widgetIcons';

export type SingletonWidgetEntry = {
  itemId: string;
  visible: boolean;
};

export type TaskbarWidget = WidgetIconSource & {
  command: string;
  subcommand: string;
  surface: 'modal' | 'timeline_singleton';
  label: string;
  modalTitle: string;
  order?: number;
};

export type DockedWidgetCard = {
  key: string;
  widget: TaskbarWidget;
  entry: SingletonWidgetEntry;
  item: Extract<TimelineItem, { type: 'command_result' }>;
};

type SingletonDockProps = {
  overlay: { open: boolean; close: () => void } | null;
  dockButtonWidgets: Accessor<TaskbarWidget[]>;
  emptyStateApps: { label: string; description: string; repo: string }[] | null;
  onBrowseApps: (repo: string | null) => void;
  dockedWidgetCards: Accessor<DockedWidgetCard[]>;
  taskbarSingletonByKey: Accessor<Record<string, SingletonWidgetEntry>>;
  expandedDockWidgetKeys: Accessor<string[]>;
  wsConnected: Accessor<boolean>;
  currentUserPubkey: Accessor<string | null>;
  dockResizable: Accessor<boolean>;
  taskbarDockKey: (command: string, subcommand: string) => string;
  onToggleTaskbarWidget: (widget: TaskbarWidget) => void;
  onDockCardElement: (key: string, el: HTMLElement) => void;
  scrollPositions: Map<string, number>;
  onOpenCommand: TimelineViewProps['onOpenCommand'];
  onRepeatSubcommand: TimelineViewProps['onRepeatSubcommand'];
  onCloseTaskbarWidget: (command: string, subcommand: string) => void;
  onReplaceCommandWeb: TimelineViewProps['onReplaceCommandWeb'];
  isWebUiBusy: TimelineViewProps['isWebUiBusy'];
  getWebEntityPending: TimelineViewProps['getWebEntityPending'];
  onRunWebAction: TimelineViewProps['onRunWebAction'];
  onFileSuggestionInput?: TimelineViewProps['onFileSuggestionInput'];
  onRunJsonCommand: TimelineViewProps['onRunJsonCommand'];
  onAppendSystem: TimelineViewProps['onAppendSystem'];
  onToggleExpandedDockWidget: (key: string) => void;
  onExpandDockWidget: (key: string) => void;
  onCollapseDockWidget: (key: string) => void;
  onStartDockResize: (event: PointerEvent) => void;
};

export function SingletonDock(props: SingletonDockProps): JSX.Element {
  let gesture: { x: number; y: number } | null = null;

  function startSwipe(event: TouchEvent): void {
    gesture = null;

    if (!props.overlay?.open || event.touches.length !== 1) {
      return;
    }

    for (const target of event.composedPath()) {
      if (target === event.currentTarget) {
        break;
      }

      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.classList.contains('widget-icon-strip') ||
          target.matches('input, textarea, select, [draggable="true"]') ||
          (target.scrollWidth > target.clientWidth &&
            /^(auto|scroll)$/.test(getComputedStyle(target).overflowX)))
      ) {
        return;
      }
    }

    const touch = event.touches[0];
    gesture = { x: touch.clientX, y: touch.clientY };
  }

  function endSwipe(event: TouchEvent): void {
    const start = gesture;
    gesture = null;

    if (!start || event.touches.length !== 0) {
      return;
    }

    const touch = event.changedTouches[0];
    const left = start.x - touch.clientX;

    if (left >= 72 && left > 1.5 * Math.abs(touch.clientY - start.y)) {
      props.overlay?.close();
    }
  }

  const dockCardKeys = createMemo(() =>
    props.dockedWidgetCards().map((card) => card.key),
  );

  const dockCardsByKey = createMemo(
    () => new Map(props.dockedWidgetCards().map((card) => [card.key, card])),
  );

  const isExpanded = (key: string) =>
    props.expandedDockWidgetKeys().includes(key);

  return (
    <>
      <aside
        class="singleton-dock"
        classList={{
          'singleton-dock--overlay': props.overlay !== null,
          'singleton-dock--open': props.overlay?.open === true,
        }}
        role={props.overlay ? 'dialog' : undefined}
        aria-modal={props.overlay?.open || undefined}
        aria-label="Widgets"
        id={props.overlay ? 'companion-widget-dock' : undefined}
        inert={props.overlay?.open === false}
        onTouchStart={startSwipe}
        onTouchEnd={endSwipe}
        onTouchCancel={() => (gesture = null)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            props.overlay?.close();
          }
        }}
      >
        <div class="singleton-dock__header">
          <Show when={!props.overlay}>
            <span>Widgets</span>
          </Show>
          <div
            class="singleton-dock__buttons"
            classList={{ 'widget-icon-strip': props.overlay !== null }}
            role="toolbar"
            aria-label="Apps"
          >
            <For each={props.dockButtonWidgets()}>
              {(widget) => {
                const key = () =>
                  props.taskbarDockKey(widget.command, widget.subcommand);

                const entry = () => props.taskbarSingletonByKey()[key()];
                const iconUrl = () => resolveWidgetIconUrl(widget);

                return (
                  <button
                    type="button"
                    class="singleton-dock__button"
                    data-story-target={`header-widget:${key()}`}
                    classList={{
                      'singleton-dock__button--open': entry() !== undefined,
                      'singleton-dock__button--active': isExpanded(key()),
                    }}
                    disabled={!props.wsConnected()}
                    onClick={() => props.onToggleTaskbarWidget(widget)}
                    title={
                      props.wsConnected()
                        ? `${widget.label} (/${widget.command} ${widget.subcommand})`
                        : 'Connect Nostr first — waiting for WebSocket'
                    }
                    aria-label={widget.label}
                  >
                    <Show when={iconUrl()} fallback={widget.label.slice(0, 1)}>
                      {(url) => (
                        <img
                          class="singleton-dock__button-icon"
                          src={url()}
                          alt=""
                          aria-hidden="true"
                          draggable={false}
                        />
                      )}
                    </Show>
                  </button>
                );
              }}
            </For>
          </div>
          <Show when={props.overlay}>
            <button
              type="button"
              class="close-btn"
              aria-label="Close"
              onClick={() => props.overlay?.close()}
            >
              ✕
            </button>
          </Show>
        </div>
        <div class="singleton-dock__cards">
          <Show
            when={dockCardKeys().length > 0}
            fallback={
              <Show
                when={props.emptyStateApps}
                fallback={
                  <div class="singleton-dock__placeholder">
                    Open a widget to keep it here while you chat.
                  </div>
                }
              >
                {(apps) => (
                  <section
                    class="singleton-dock__essentials"
                    aria-label="Essential Apps"
                  >
                    <h2>Essential Apps</h2>
                    <ul>
                      <For each={apps()}>
                        {(app) => (
                          <li>
                            <button
                              type="button"
                              class="web-button singleton-dock__app"
                              disabled={!props.wsConnected()}
                              onClick={() => props.onBrowseApps(app.repo)}
                            >
                              <strong>{app.label}</strong>
                              <span>{app.description}</span>
                            </button>
                          </li>
                        )}
                      </For>
                    </ul>
                    <button
                      type="button"
                      class="web-button singleton-dock__browse-apps"
                      disabled={!props.wsConnected()}
                      onClick={() => props.onBrowseApps(null)}
                    >
                      Browse all apps <span aria-hidden="true">→</span>
                    </button>
                  </section>
                )}
              </Show>
            }
          >
            <For each={dockCardKeys()}>
              {(cardKey) => (
                <DockCardSlot
                  card={() => dockCardsByKey().get(cardKey) ?? null}
                  dockProps={props}
                  isExpanded={isExpanded}
                />
              )}
            </For>
          </Show>
        </div>
      </aside>
      <Show when={props.dockResizable()}>
        <div
          class="workspace-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize widget dock"
          onPointerDown={props.onStartDockResize}
        />
      </Show>
    </>
  );
}

type DockCardSlotProps = {
  card: Accessor<DockedWidgetCard | null>;
  dockProps: SingletonDockProps;
  isExpanded: (key: string) => boolean;
};

function DockCardSlot(props: DockCardSlotProps): JSX.Element {
  const dockProps = props.dockProps;

  return (
    <Show when={props.card()}>
      {(dockCard) => (
        <section
          class="singleton-dock-card"
          classList={{
            'singleton-dock-card--focused': props.isExpanded(dockCard().key),
            'singleton-dock-card--active': props.isExpanded(dockCard().key),
          }}
          tabIndex={-1}
          ref={(el) => dockProps.onDockCardElement(dockCard().key, el)}
        >
          <div class="singleton-dock-card__body">
            <Show keyed when={dockCard().item.id}>
              {(itemId) => (
                <TimelineCommandResultCard
                  item={dockCard().item}
                  iconUrl={resolveWidgetIconUrl(dockCard().widget)}
                  onOpenCommand={dockProps.onOpenCommand}
                  onRepeatSubcommand={dockProps.onRepeatSubcommand}
                  onDeleteTimelineItem={() =>
                    dockProps.onCloseTaskbarWidget(
                      dockCard().widget.command,
                      dockCard().widget.subcommand,
                    )
                  }
                  onReplaceCommandWeb={dockProps.onReplaceCommandWeb}
                  isWebUiBusy={dockProps.isWebUiBusy}
                  getWebEntityPending={dockProps.getWebEntityPending}
                  onRunWebAction={dockProps.onRunWebAction}
                  onFileSuggestionInput={dockProps.onFileSuggestionInput}
                  onRunJsonCommand={dockProps.onRunJsonCommand}
                  onAppendSystem={dockProps.onAppendSystem}
                  currentUserPubkey={dockProps.currentUserPubkey()}
                  renderSurface="dock"
                  bodyScroll={{
                    initial: dockProps.scrollPositions.get(itemId) ?? 0,
                    save: (top) => dockProps.scrollPositions.set(itemId, top),
                  }}
                  dockAvailable={true}
                  collapsed={!props.isExpanded(dockCard().key)}
                  onHeadClick={() =>
                    dockProps.onToggleExpandedDockWidget(dockCard().key)
                  }
                  onCollapsedChange={(collapsed) => {
                    if (collapsed) {
                      dockProps.onCollapseDockWidget(dockCard().key);

                      return;
                    }

                    dockProps.onExpandDockWidget(dockCard().key);
                  }}
                />
              )}
            </Show>
          </div>
        </section>
      )}
    </Show>
  );
}
