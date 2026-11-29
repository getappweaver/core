import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

import { spawnSync } from 'bun';

export type RuntimePreparationProps = {
  root: string;
  webUi: boolean;
  demoMode: boolean;
};

function recordPath(root: string): string {
  return join(root, '.appweaver', 'prepared-commit');
}

function readHead(root: string): string {
  const result = spawnSync({
    cmd: ['git', 'rev-parse', '--verify', 'HEAD^{commit}'],
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  if (result.exitCode !== 0) {
    throw new Error(
      result.stderr.toString().trim() || 'Cannot identify source.',
    );
  }

  return result.stdout.toString().trim();
}

export function isRuntimePrepared(root: string, sourceSha: string): boolean {
  try {
    return readFileSync(recordPath(root), 'utf8').trim() === sourceSha;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }

    throw error;
  }
}

type RunPreparationCommandProps = {
  root: string;
  args: string[];
  demoMode: boolean;
};

function runPreparationCommand({
  root,
  args,
  demoMode,
}: RunPreparationCommandProps): void {
  const result = spawnSync({
    cmd: [process.execPath, ...args],
    cwd: root,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    env: { ...process.env, APPWEAVER_DEMO: demoMode ? '1' : '0' },
  });

  if (result.exitCode !== 0) {
    throw new Error(`bun ${args.join(' ')} failed (exit ${result.exitCode}).`);
  }
}

export function prepareRuntime(
  props: RuntimePreparationProps,
  ifNeeded: boolean,
): void {
  const sourceSha = readHead(props.root);
  const record = recordPath(props.root);

  if (ifNeeded && isRuntimePrepared(props.root, sourceSha)) {
    return;
  }

  rmSync(record, { force: true });

  console.log('[prepare-runtime] Installing locked dependencies...');

  runPreparationCommand({
    root: props.root,
    args: ['install', '--frozen-lockfile'],
    demoMode: props.demoMode,
  });

  if (props.webUi) {
    console.log('[prepare-runtime] Building web UI...');

    runPreparationCommand({
      root: props.root,
      args: ['run', 'web:build'],
      demoMode: props.demoMode,
    });
  }

  if (readHead(props.root) !== sourceSha) {
    throw new Error(
      'Git HEAD changed during preparation; retry runtime:prepare.',
    );
  }

  mkdirSync(dirname(record), { recursive: true });
  const temporary = `${record}.${process.pid}.tmp`;

  writeFileSync(temporary, `${sourceSha}\n`);
  renameSync(temporary, record);
  console.log(`[prepare-runtime] Prepared ${sourceSha}.`);
}
