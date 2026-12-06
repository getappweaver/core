import { realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';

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
