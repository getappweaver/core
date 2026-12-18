import type { SimplePool } from 'nostr-tools';
import type { z } from 'zod';

import type { NotificationPublisher } from '@src/core/notifications';
import type { PluginAgentService } from '@src/core/plugin';

import type { StoryDefinition } from './story-definition';

export type AiExecuteToolProps<TCall = unknown, TDb = unknown> = {
  alias: string;
  prefix: string;
  call: TCall;
  db: TDb;
  agent: PluginAgentService;
  pool?: SimplePool;
  masterPubkey?: string;
  getWotScore?: (pubkey: string, rootPubkey?: string) => number | null;
  /** AppWeaver session running the caller, when the transport provides one. */
  sessionId?: string | null;
  notifications?: NotificationPublisher;
};

export type AiDefinition<
  TToolCallSchema extends z.ZodType = z.ZodType,
  TCall = unknown,
  TDb = unknown,
  TStoryState = unknown,
> = {
  toolCallSchema: TToolCallSchema;
  skillDescription: string;
  openDb: () => TDb;
  executeTool: (props: AiExecuteToolProps<TCall, TDb>) => Promise<string>;
  agentInstructions?: (alias: string, prefix: string) => string;
  skillNotes?: string;
  skillRules?: string[];
  demoStories?: StoryDefinition<TStoryState>[];
};
