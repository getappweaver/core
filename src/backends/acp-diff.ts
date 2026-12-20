import { isAbsolute, relative } from 'path';

import { z } from 'zod';

import type { AgentFileDiff } from './agent-stream-chunk';

const AcpDiffContentSchema = z.object({
  type: z.literal('diff'),
  path: z.string().min(1).max(2_000),
  oldText: z.string().nullish(),
  newText: z.string(),
});

type DiffOp = {
  kind: 'equal' | 'delete' | 'insert';
  line: string;
};

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }

  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  if (lines[lines.length - 1] === '') {
    lines.pop();
  }

  return lines;
}

function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  let start = 0;

  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;

  while (
    oldEnd > start &&
    newEnd > start &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const prefix: DiffOp[] = oldLines
    .slice(0, start)
    .map((line) => ({ kind: 'equal', line }));

  const suffix: DiffOp[] = oldLines
    .slice(oldEnd)
    .map((line) => ({ kind: 'equal', line }));

  const midOld = oldLines.slice(start, oldEnd);
  const midNew = newLines.slice(start, newEnd);

  if (midOld.length === 0 && midNew.length === 0) {
    return [...prefix, ...suffix];
  }

  if (midOld.length === 0) {
    return [
      ...prefix,
      ...midNew.map((line): DiffOp => ({ kind: 'insert', line })),
      ...suffix,
    ];
  }

  if (midNew.length === 0) {
    return [
      ...prefix,
      ...midOld.map((line): DiffOp => ({ kind: 'delete', line })),
      ...suffix,
    ];
  }

  // Fallback for very large diffs to stay bounded in CPU/memory.
  if (midOld.length * midNew.length > 500_000) {
    return [
      ...prefix,
      ...midOld.map((line): DiffOp => ({ kind: 'delete', line })),
      ...midNew.map((line): DiffOp => ({ kind: 'insert', line })),
      ...suffix,
    ];
  }

  const rows = midOld.length + 1;
  const cols = midNew.length + 1;
  const dp = new Int32Array(rows * cols);

  for (let i = midOld.length - 1; i >= 0; i -= 1) {
    for (let j = midNew.length - 1; j >= 0; j -= 1) {
      if (midOld[i] === midNew[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
      } else {
        dp[i * cols + j] = Math.max(
          dp[(i + 1) * cols + j]!,
          dp[i * cols + (j + 1)]!,
        );
      }
    }
  }

  const middle: DiffOp[] = [];
  let i = 0;
  let j = 0;

  while (i < midOld.length && j < midNew.length) {
    if (midOld[i] === midNew[j]) {
      middle.push({ kind: 'equal', line: midOld[i]! });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
      middle.push({ kind: 'delete', line: midOld[i]! });
      i += 1;
    } else {
      middle.push({ kind: 'insert', line: midNew[j]! });
      j += 1;
    }
  }

  while (i < midOld.length) {
    middle.push({ kind: 'delete', line: midOld[i]! });
    i += 1;
  }

  while (j < midNew.length) {
    middle.push({ kind: 'insert', line: midNew[j]! });
    j += 1;
  }

  return [...prefix, ...middle, ...suffix];
}

function normalizeDiffPath(rawPath: string, cwd: string): string {
  if (!isAbsolute(rawPath)) {
    return rawPath;
  }

  const rel = relative(cwd, rawPath);

  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
    return rel;
  }

  return rawPath;
}

type BuildUnifiedDiffProps = {
  file: string;
  oldText: string | null;
  newText: string;
};

function buildUnifiedDiff({
  file,
  oldText,
  newText,
}: BuildUnifiedDiffProps): AgentFileDiff {
  const isAdded = oldText === null;
  const oldLines = splitLines(oldText ?? '');
  const newLines = splitLines(newText);
  const ops = computeLineOps(oldLines, newLines);

  let additions = 0;
  let deletions = 0;

  for (const op of ops) {
    if (op.kind === 'insert') {
      additions += 1;
    } else if (op.kind === 'delete') {
      deletions += 1;
    }
  }

  const status: AgentFileDiff['status'] = isAdded
    ? 'added'
    : newText.length === 0 && (oldText?.length ?? 0) > 0
      ? 'deleted'
      : 'modified';

  const contextLines = 3;
  const changedIndices: number[] = [];

  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.kind !== 'equal') {
      changedIndices.push(idx);
    }
  }

  const headerLines = [
    `diff --git a/${file} b/${file}`,
    isAdded ? '--- /dev/null' : `--- a/${file}`,
    status === 'deleted' ? '+++ /dev/null' : `+++ b/${file}`,
  ];

  if (changedIndices.length === 0) {
    return {
      file,
      patch: headerLines.join('\n'),
      additions: 0,
      deletions: 0,
      status,
    };
  }

  const ranges: Array<{ start: number; end: number }> = [];

  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const last = ranges[ranges.length - 1];

    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const oldLineAtOp: number[] = [];
  const newLineAtOp: number[] = [];
  let oldCursor = 1;
  let newCursor = 1;

  for (const op of ops) {
    oldLineAtOp.push(oldCursor);
    newLineAtOp.push(newCursor);

    if (op.kind !== 'insert') {
      oldCursor += 1;
    }

    if (op.kind !== 'delete') {
      newCursor += 1;
    }
  }

  const patchLines = [...headerLines];

  for (const range of ranges) {
    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];

    for (let idx = range.start; idx <= range.end; idx += 1) {
      const op = ops[idx]!;

      if (op.kind === 'equal') {
        oldCount += 1;
        newCount += 1;
        body.push(` ${op.line}`);
      } else if (op.kind === 'delete') {
        oldCount += 1;
        body.push(`-${op.line}`);
      } else {
        newCount += 1;
        body.push(`+${op.line}`);
      }
    }

    const oldStart = oldCount === 0 ? 0 : oldLineAtOp[range.start]!;
    const newStart = newCount === 0 ? 0 : newLineAtOp[range.start]!;

    patchLines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    patchLines.push(...body);
  }

  return {
    file,
    patch: patchLines.join('\n'),
    additions,
    deletions,
    status,
  };
}

export function extractAcpToolDiffs(
  content: unknown,
  cwd: string,
): AgentFileDiff[] {
  if (!Array.isArray(content)) {
    return [];
  }

  const diffs: AgentFileDiff[] = [];

  for (const item of content) {
    const parsed = AcpDiffContentSchema.safeParse(item);

    if (!parsed.success) {
      continue;
    }

    const file = normalizeDiffPath(parsed.data.path, cwd);

    diffs.push(
      buildUnifiedDiff({
        file,
        oldText: parsed.data.oldText ?? null,
        newText: parsed.data.newText,
      }),
    );
  }

  return diffs;
}
