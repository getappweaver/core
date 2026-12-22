import { z } from 'zod';

import { AgentBackendNameSchema } from '@src/db';
import { createRepresentationSchema } from '@src/system/representation';

export const AiUsagesBackendSchema = z.union([
  AgentBackendNameSchema,
  z.literal('acp'),
]);

export type AiUsagesBackend = z.infer<typeof AiUsagesBackendSchema>;

export const ChatgptUsageWindowSchema = z.object({
  used_percent: z.number(),
  limit_window_seconds: z.number(),
  reset_after_seconds: z.number(),
  reset_at: z.number(),
});

export const ChatgptRateLimitSchema = z.object({
  allowed: z.boolean(),
  limit_reached: z.boolean(),
  primary_window: ChatgptUsageWindowSchema.nullable().optional(),
  secondary_window: ChatgptUsageWindowSchema.nullable().optional(),
});

export const ChatgptCreditsSchema = z.object({
  has_credits: z.boolean(),
  unlimited: z.boolean(),
  overage_limit_reached: z.boolean(),
  balance: z.string().nullable().optional(),
});

export const ChatgptAdditionalRateLimitSchema = z.object({
  limit_name: z.string().optional(),
  metered_feature: z.string().optional(),
  rate_limit: ChatgptRateLimitSchema.nullable().optional(),
});

export const ChatgptUsagePayloadSchema = z.object({
  plan_type: z.string().nullable().optional(),
  rate_limit: ChatgptRateLimitSchema.nullable().optional(),
  code_review_rate_limit: ChatgptRateLimitSchema.nullable().optional(),
  additional_rate_limits: z
    .array(ChatgptAdditionalRateLimitSchema)
    .nullable()
    .optional(),
  credits: ChatgptCreditsSchema.nullable().optional(),
  rate_limit_reset_credits: z
    .object({
      available_count: z.number(),
      applicable_available_count: z.number(),
    })
    .nullable()
    .optional(),
});

export type ChatgptUsagePayload = z.infer<typeof ChatgptUsagePayloadSchema>;

export const AiUsageWindowSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  usedPercent: z.number(),
  limitWindowSeconds: z.number(),
  resetAfterSeconds: z.number(),
  resetAtEpochSeconds: z.number().int(),
  allowed: z.boolean(),
  limitReached: z.boolean(),
});

export type AiUsageWindow = z.infer<typeof AiUsageWindowSchema>;

export const AiUsagesCreditsSchema = z.object({
  hasCredits: z.boolean(),
  unlimited: z.boolean(),
  overageLimitReached: z.boolean(),
  balance: z.string().nullable(),
});

export const AiUsagesDataSchema = z.discriminatedUnion('view', [
  z.object({
    view: z.literal('usage'),
    backend: AiUsagesBackendSchema,
    modelSourceId: z.string().min(1),
    modelSourceTitle: z.string().min(1),
    modelId: z.string().min(1),
    provider: z.string().min(1),
    planType: z.string().nullable(),
    allowed: z.boolean(),
    limitReached: z.boolean(),
    windows: z.array(AiUsageWindowSchema),
    credits: AiUsagesCreditsSchema.nullable(),
    fetchedAtMs: z.number().int(),
  }),
  z.object({
    view: z.literal('unavailable'),
    backend: AiUsagesBackendSchema,
    modelSourceId: z.string().min(1),
    modelSourceTitle: z.string().min(1),
    modelId: z.string().nullable(),
    provider: z.string().nullable(),
    reason: z.string().min(1),
    hint: z.string().nullable(),
  }),
]);

export const AiUsagesRepresentationSchema = createRepresentationSchema(
  AiUsagesDataSchema,
).extend({
  kind: z.literal('ai.usages'),
});

export type AiUsagesRepresentation = z.infer<
  typeof AiUsagesRepresentationSchema
>;
