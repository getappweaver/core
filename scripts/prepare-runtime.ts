#!/usr/bin/env bun
import { join } from 'path';

import { prepareRuntime } from '../src/core/runtime-preparation';

try {
  prepareRuntime(
    {
      root: join(import.meta.dir, '..'),
      webUi: (process.env.START_WEB_UI ?? '1') !== '0',
      demoMode: process.env.APPWEAVER_DEMO === '1',
    },
    process.argv.slice(2).includes('--if-needed'),
  );
} catch (error) {
  console.error('[prepare-runtime]', error);
  process.exit(1);
}
