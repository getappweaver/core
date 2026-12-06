import { createHash } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';

import { zipSync, type Zippable } from 'fflate';

export const ICON_MANIFEST = '/api/companion/icons/v1/manifest';
const ARCHIVE = /^\/api\/companion\/icons\/v1\/archive\?sha256=([a-f0-9]{64})$/;
const MAX_FILE = 256 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
const MAX_COUNT = 512;

export function isCompanionIconArchiveTarget(target: string) {
  return target === ICON_MANIFEST || ARCHIVE.test(target);
}

async function buildArchive(root: string) {
  const publicRoot = await realpath(join(root, 'web', 'public'));
  const files: Zippable = Object.create(null);
  let total = 0;
  let count = 0;
  async function collect(directory: string, parent: string, nested: boolean) {
    const children = await readdir(directory, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return [];
        }

        throw error;
      },
    );

    for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = `${parent}/${child.name}`;
      const path = join(directory, child.name);

      if (nested && child.isDirectory()) {
        await collect(path, relative, false);
      } else if (child.isFile() && isCompanionIconPath(`/${relative}`)) {
        const resolved = await realpath(path);

        if (
          !resolved.startsWith(join(publicRoot, parent.split('/')[0]) + sep)
        ) {
          continue;
        }

        const file = Bun.file(resolved);

        if (file.size < 1 || file.size > MAX_FILE) {
          continue;
        }

        const data = await file.bytes();

        if (data.length < 1 || data.length > MAX_FILE) {
          continue;
        }

        total += data.length;

        if (++count > MAX_COUNT || total > MAX_TOTAL) {
          throw new Error('Companion icon archive exceeds limits');
        }

        files[relative] = [data, { mtime: new Date(2000, 0, 1) }];
      }
    }
  }

  await collect(join(publicRoot, 'builtin-icons'), 'builtin-icons', false);
  await collect(join(publicRoot, 'plugin-icons'), 'plugin-icons', true);
  const bytes = Uint8Array.from(zipSync(files));

  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export function createCompanionIconArchive(root: string) {
  let snapshot: Awaited<ReturnType<typeof buildArchive>> | null = null;
  let pending: Promise<void> | null = null;
  let refreshed = 0;
  const headers = { 'Cache-Control': 'no-store' };

  return async (target: string): Promise<Response> => {
    if (target === ICON_MANIFEST) {
      if (Date.now() - refreshed >= 10_000) {
        pending ??= buildArchive(root)
          .then((result) => {
            snapshot = result;
            refreshed = Date.now();
          })
          .catch(() => {})
          .finally(() => {
            pending = null;
          });

        await pending;
      }

      return snapshot
        ? Response.json(
            { sha256: snapshot.sha256, size: snapshot.bytes.length },
            { headers },
          )
        : new Response(null, { status: 503, headers });
    }

    if (!snapshot || snapshot.sha256 !== ARCHIVE.exec(target)?.[1]) {
      return new Response(null, { status: 409, headers });
    }

    return new Response(snapshot.bytes, {
      headers: { ...headers, 'Content-Type': 'application/zip' },
    });
  };
}

const imageTypes = new Map([
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
]);

const name = '[A-Za-z0-9_][A-Za-z0-9_.-]*';

const iconPath = new RegExp(
  `^/(?:builtin-icons|plugin-icons/${name})/${name}\\.(?:svg|png|webp)$`,
  'i',
);

export function isCompanionIconPath(path: string): boolean {
  return path.length <= 512 && iconPath.test(path);
}

export async function serveCompanionIcon(
  root: string,
  path: string,
): Promise<Response> {
  if (isCompanionIconPath(path)) {
    try {
      const publicRoot = await realpath(join(root, 'web', 'public'));
      const file = await realpath(join(publicRoot, path.slice(1)));
      const iconRoot = join(publicRoot, path.split('/')[1]);
      const type = imageTypes.get(extname(path).toLowerCase());

      if (type && file.startsWith(iconRoot + sep)) {
        const info = await stat(file);

        if (info.isFile() && info.size > 0 && info.size <= 256 * 1024) {
          return new Response(Bun.file(file), {
            headers: {
              'Content-Type': type,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              'Content-Security-Policy': "default-src 'none'; sandbox",
            },
          });
        }
      }
    } catch {
      // The installed plugin may no longer publish this icon.
    }
  }

  return new Response(null, {
    status: 404,
    headers: { 'Cache-Control': 'no-store' },
  });
}
