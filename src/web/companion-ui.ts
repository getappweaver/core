import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const COMPANION_UI_BRIDGE = 1;
export const COMPANION_UI_LIMIT = 32 * 1024 * 1024;
export const COMPANION_UI_MANIFEST = '/api/companion/ui/v1/manifest';
export const COMPANION_UI_BUNDLE = '/api/companion/ui/v1/bundle';

export function readCompanionSourceVersion(root: string): string | null {
  try {
    const { version } = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    );

    return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)
      ? version
      : null;
  } catch {
    return null;
  }
}

export function companionUiFilename(version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Invalid AppWeaver version for companion UI');
  }

  return `ui-v${COMPANION_UI_BRIDGE}-${version}.gz`;
}

export function loadCompanionUi(root: string, version: string) {
  try {
    const path = join(
      root,
      'web',
      'companion-dist',
      companionUiFilename(version),
    );

    const size = statSync(path).size;

    if (size <= 0 || size > COMPANION_UI_LIMIT) {
      return null;
    }

    const bundle = readFileSync(path);

    if (bundle.length !== size) {
      return null;
    }

    const manifest = {
      version,
      bridge: COMPANION_UI_BRIDGE,
      size,
      sha256: createHash('sha256').update(bundle).digest('hex'),
    };

    return { manifest, bundle };
  } catch {
    return null;
  }
}
