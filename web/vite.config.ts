import { resolve } from 'path';

import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import solid from 'vite-plugin-solid';

import { version } from '../package.json';

const devHost = process.env.BOT_WEB_HOST?.trim() || '127.0.0.1';
const devPort = Number.parseInt(process.env.BOT_WEB_UI_PORT ?? '5552', 10);
const backendHostRaw = process.env.BOT_WEB_HOST?.trim() || '127.0.0.1';
const backendHost =
  backendHostRaw === '0.0.0.0' || backendHostRaw === '::'
    ? '127.0.0.1'
    : backendHostRaw;
const backendPort = Number.parseInt(process.env.BOT_WEB_PORT ?? '5551', 10);
const backendPortSafe = Number.isNaN(backendPort) ? 5551 : backendPort;
const backendHttpOrigin = `http://${backendHost}:${backendPortSafe}`;
const backendWsOrigin = `ws://${backendHost}:${backendPortSafe}`;
const setupOnlyMode = ['BOT_KEY', 'BOT_MASTER_PUBKEY', 'BOT_RELAYS'].some(
  (name) => (process.env[name]?.trim() ?? '').length === 0,
);
const demoMode = process.env.APPWEAVER_DEMO === '1';
const embeddedDemoBuild = process.env.APPWEAVER_DEMO_EMBEDDED === '1';
const androidCompanion = process.env.APPWEAVER_ANDROID_COMPANION === '1';

const companionUiVersion: Plugin = {
  name: 'companion-ui-version',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'companion-version.json',
      source: JSON.stringify({ version }),
    });
  },
};

export default defineConfig({
  base: embeddedDemoBuild ? '/demo/app/' : '/',
  plugins: [
    solid(),
    ...(androidCompanion ? [companionUiVersion] : []),
    VitePWA({
      disable: androidCompanion,
      injectRegister: androidCompanion ? false : 'auto',
      registerType: 'prompt',
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      manifest: {
        id: '/',
        name: 'AppWeaver',
        short_name: 'AppWeaver',
        description: 'AppWeaver command and chat UI',
        theme_color: '#121218',
        background_color: '#121218',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: 'favicon/android-chrome-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'favicon/android-chrome-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
        ],
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff2}'],
        // Never fail the runtime web build over Workbox's 2 MiB precache limit.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
  resolve: {
    alias: {
      '@src': resolve(import.meta.dirname, '..', 'src'),
      '@web': resolve(import.meta.dirname, '..', 'web'),
    },
    dedupe: ['solid-js', 'solid-js/web'],
  },
  define: {
    'import.meta.env.VITE_APPWEAVER_ANDROID_COMPANION': JSON.stringify(androidCompanion),
    'import.meta.env.VITE_APPWEAVER_DEMO': JSON.stringify(demoMode),
    'import.meta.env.VITE_APPWEAVER_DEMO_EMBEDDED': JSON.stringify(
      embeddedDemoBuild,
    ),
  },
  root: import.meta.dirname,
  server: {
    host: devHost,
    port: Number.isNaN(devPort) ? 5552 : devPort,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: backendHttpOrigin,
        changeOrigin: true,
      },
      ...(setupOnlyMode
        ? {}
        : {
            '/ws': {
              target: backendWsOrigin,
              ws: true,
              changeOrigin: true,
            },
          }),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Keep the app entry under Workbox's 2 MiB per-file precache limit.
        manualChunks(id) {
          if (id.includes('/node_modules/highlight.js/lib/')) return 'highlight';
        },
      },
    },
  },
});
