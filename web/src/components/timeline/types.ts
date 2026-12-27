import type { WebAction, WebNodeRoot } from '@src/web/ui-schema';

import type { RunWebActionParams } from '../../commands/types';
import type { LayoutPrefs } from '../../layout/desktopLayoutPrefs';
import type { TimelineItem } from '../../types';
import type { ToolIntervention } from '../../ws-types';

import type { WebFileSuggestionInputHandler } from '../web-node/contexts';

export type TimelineViewProps = {
  activeFormId: string | null;
  timeline: TimelineItem[];
  firstUnreadId: string | null;
  showBottomFade: boolean;
  isTimelineItemHidden?: (
    item: Extract<TimelineItem, { type: 'command_result' }>,
  ) => boolean;
  setTimelineRef: (el: HTMLDivElement) => void;
  onOpenCommand: (command: string) => void;
  onRepeatSubcommand: (
    item: Extract<TimelineItem, { type: 'command_result' | 'command_form' }>,
  ) => void;
  onDeleteTimelineItem: (itemId: string) => void;
  onReplaceCommandWeb: (itemId: string, web: WebNodeRoot) => void;
  onAppendSystem: (text: string) => void;
  currentUserPubkey: string | null;
  isWebUiBusy: (sourceId: string) => boolean;
  getWebEntityPending: (
    sourceId: string,
    entityKey: string,
  ) => import('../../commands/types').WebEntityPendingState;
  onRunWebAction: (action: WebAction, params?: RunWebActionParams) => void;
  onFileSuggestionInput?: WebFileSuggestionInputHandler;
  onRunJsonCommand: (props: {
    command: string;
    subcommand: string;
    payload: unknown;
  }) => Promise<string>;
  onRunJsonCommandOutput: (props: {
    command: string;
    subcommand: string;
    payload: unknown;
  }) => Promise<import('../../commands/types').SplitCommandOutput>;
  onReplaceTimelineItem: (item: TimelineItem) => void;
  onUpdateFormValue: (
    itemId: string,
    source: 'arguments' | 'options',
    name: string,
    value: unknown,
  ) => void;
  onSubmitForm: (itemId: string) => void;
  toolInterventions?: Record<string, ToolIntervention>;
  onResolveToolIntervention?: (props: {
    intervention: ToolIntervention;
    action: 'continue' | 'stop' | 'send';
    output: string | null;
    remember: boolean;
    ruleArgumentKey: string | null;
    rulePattern: string | null;
  }) => void;
  onOpenToolInvocations?: () => void;
  dockAvailable?: boolean;
  layoutPrefs?: LayoutPrefs;
  onUpdateLayoutPrefs?: (updater: (prefs: LayoutPrefs) => LayoutPrefs) => void;
};
