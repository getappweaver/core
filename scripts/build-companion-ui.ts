import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  COMPANION_UI_LIMIT,
  companionUiFilename,
} from '../src/web/companion-ui';

const buildRoot = resolve(import.meta.dirname, '..');
const output = join(buildRoot, 'web', 'companion-dist');
const client = join(output, 'client');
const allowed = /\.(?:html|js|css|png|svg|ico|jpe?g|webp|woff2?|json)$/;

function collect(directory: string, prefix: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(entry.name)) {
      return [];
    }

    const path = prefix + entry.name;

    if (entry.isDirectory()) {
      return collect(join(directory, entry.name), `${path}/`);
    }

    return entry.isFile() && allowed.test(path) ? [path] : [];
  });
}

if (
  process.env.APPWEAVER_DEMO !== '1' &&
  process.env.APPWEAVER_DEMO_EMBEDDED !== '1'
) {
  const build = Bun.spawnSync({
    cmd: [
      process.execPath,
      'x',
      '--no-install',
      'vite',
      'build',
      '--config',
      'web/vite.config.ts',
      '--outDir',
      client,
      '--emptyOutDir',
    ],
    cwd: buildRoot,
    env: { ...process.env, APPWEAVER_ANDROID_COMPANION: '1' },
    stdout: 'inherit',
    stderr: 'inherit',
  });

  if (build.exitCode !== 0) {
    process.exit(build.exitCode ?? 1);
  }

  const names = collect(client, '').sort();

  if (!names.includes('index.html') || names.length > 4096) {
    throw new Error('Incomplete or oversized companion UI file list');
  }

  let total = 0;

  const files = names.map((name) => {
    const bytes = readFileSync(join(client, name));
    total += bytes.length;

    if (total > COMPANION_UI_LIMIT) {
      throw new Error('Companion UI exceeds the wrapper size limit');
    }

    return bytes;
  });

  const entries = names.map((path, i) => ({ path, size: files[i].length }));
  const header = Buffer.from(JSON.stringify(entries));

  if (header.length > 1024 * 1024) {
    throw new Error('Companion UI file list exceeds the wrapper size limit');
  }

  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  const archive = gzipSync(Buffer.concat([length, header, ...files]));

  if (archive.length > COMPANION_UI_LIMIT) {
    throw new Error('Compressed companion UI exceeds the wrapper size limit');
  }

  const { version } = JSON.parse(
    readFileSync(join(buildRoot, 'package.json'), 'utf8'),
  ) as { version: string };

  const target = join(output, companionUiFilename(version));
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, archive);
  renameSync(temp, target);
}
