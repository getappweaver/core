import { z } from 'zod';

import type { AiUsageWindow } from './representation';

const AGY_USAGE_TIMEOUT_MS = 20_000;
const FIVE_HOUR_SECONDS = 18_000;
const WEEKLY_SECONDS = 604_800;

const AgyBucketSchema = z.object({
  id: z.string(),
  window: z.string(),
  remaining_fraction: z.number(),
  reset_time: z.string(),
});

const AgyGroupSchema = z.object({
  name: z.string().min(1),
  description: z.string().nullish(),
  buckets: z.array(AgyBucketSchema),
});

const AgyUsageOutputSchema = z.object({
  command: z.object({
    data: z.object({ groups: z.array(AgyGroupSchema) }),
  }),
});

type AgyUsageGroup = z.infer<typeof AgyGroupSchema>;

export type AgyUsageResult =
  | { status: 'ok'; groups: AgyUsageGroup[] }
  | { status: 'failed'; reason: string };

type FetchAgyUsageProps = {
  executable: string;
  cwd: string;
};

/** Runs `agy usage --json`, which reads the signed-in Antigravity account. */
export async function fetchAgyUsage({
  executable,
  cwd,
}: FetchAgyUsageProps): Promise<AgyUsageResult> {
  let stdout: string;

  try {
    const proc = Bun.spawn([executable, 'usage', '--json'], {
      cwd,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      signal: AbortSignal.timeout(AGY_USAGE_TIMEOUT_MS),
    });

    const [out, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);

    if (exitCode !== 0) {
      return {
        status: 'failed',
        reason: `"agy usage" exited with code ${exitCode}. Sign in with "agy login" and retry.`,
      };
    }

    stdout = out;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return {
      status: 'failed',
      reason: `Could not run "agy usage": ${message}`,
    };
  }

  let raw: unknown;

  try {
    raw = JSON.parse(stdout);
  } catch {
    return { status: 'failed', reason: '"agy usage" returned invalid JSON.' };
  }

  const parsed = AgyUsageOutputSchema.safeParse(raw);

  if (!parsed.success) {
    return {
      status: 'failed',
      reason: 'Unexpected output from "agy usage". Update agy and retry.',
    };
  }

  return { status: 'ok', groups: parsed.data.command.data.groups };
}

type GroupMatchesModelProps = {
  group: AgyUsageGroup;
  modelLabel: string | null;
};

/** Group descriptions list their model names, e.g. "Gemini Neon, Gemini Carbon". */
function groupMatchesModel({
  group,
  modelLabel,
}: GroupMatchesModelProps): boolean {
  if (!modelLabel || !group.description) {
    return false;
  }

  return group.description.toLowerCase().includes(modelLabel.toLowerCase());
}

type BuildAgyUsageWindowsProps = {
  groups: AgyUsageGroup[];
  modelLabel: string | null;
  nowMs: number;
};

export type AgyUsageWindows = {
  windows: AiUsageWindow[];
  limitReached: boolean;
};

/** Windows of the group holding the active model come first. */
export function buildAgyUsageWindows({
  groups,
  modelLabel,
  nowMs,
}: BuildAgyUsageWindowsProps): AgyUsageWindows {
  const matched = groups.filter((group) =>
    groupMatchesModel({ group, modelLabel }),
  );

  const ordered = [
    ...matched,
    ...groups.filter((group) => !matched.includes(group)),
  ];

  const windows: AiUsageWindow[] = [];

  for (const group of ordered) {
    for (const bucket of group.buckets) {
      const isFiveHour = bucket.window === '5h';
      const isWeekly = bucket.window === 'weekly';
      const resetMs = Date.parse(bucket.reset_time);
      const remaining = Math.max(0, Math.min(1, bucket.remaining_fraction));

      const limitWindowSeconds = isFiveHour
        ? FIVE_HOUR_SECONDS
        : isWeekly
          ? WEEKLY_SECONDS
          : 0;

      const windowLabel = isFiveHour
        ? '5-hour limit'
        : isWeekly
          ? 'Weekly limit'
          : `${bucket.window} limit`;

      windows.push({
        id: `${group.name}-${bucket.id}`,
        label: `${group.name} · ${windowLabel}`,
        usedPercent: (1 - remaining) * 100,
        limitWindowSeconds,
        resetAfterSeconds: Number.isFinite(resetMs)
          ? Math.max(0, Math.round((resetMs - nowMs) / 1_000))
          : 0,
        resetAtEpochSeconds: Number.isFinite(resetMs)
          ? Math.trunc(resetMs / 1_000)
          : 0,
        allowed: remaining > 0,
        limitReached: remaining <= 0,
      });
    }
  }

  const relevantIds = new Set(
    (matched.length > 0 ? matched : groups).map((group) => group.name),
  );

  const limitReached = windows.some(
    (window) =>
      window.limitReached &&
      [...relevantIds].some((name) => window.id.startsWith(`${name}-`)),
  );

  return { windows, limitReached };
}
