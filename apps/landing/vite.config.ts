import { resolve } from 'path';

import { defineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import tailwindcss from '@tailwindcss/vite';
import { officialApps } from './src/generated/plugin-content';

type LandingRouteRequestProps = {
  req: { url?: string };
  res: {
    statusCode: number;
    setHeader: (name: string, value: string) => void;
    end: () => void;
  };
  next: () => void;
  appRouteTarget: 'spa' | 'static';
};

function landingRoutesPlugin(): Plugin {
  const redirects = new Map([['/demo/app', '/demo/app/'], ['/android', '/android/'], ['/install', '/install/']]);
  const appRoutes = new Set([...officialApps.map((app) => app.href)]);

  function handleRequest({
    req,
    res,
    next,
    appRouteTarget,
  }: LandingRouteRequestProps): void {
    const url = req.url ? req.url.split('?')[0] : null;
    const target = url ? redirects.get(url) : null;

    if (target) {
      res.statusCode = 302;
      res.setHeader('Location', target);
      res.end();

      return;
    }

    if (url === '/blog') {
      res.statusCode = 302;
      res.setHeader('Location', '/blog/');
      res.end();

      return;
    }

    if ((url?.startsWith('/blog/') || url?.startsWith('/docs/')) && !url.split('/').at(-1)?.includes('.')) {
      req.url = url.endsWith('/') ? `${url}index.html` : `${url}/index.html`;
    }

    if (url && appRoutes.has(url)) {
      req.url = appRouteTarget === 'spa' ? '/index.html' : `${url}/index.html`;
    }

    if (appRouteTarget === 'spa' && url) {
      for (const app of officialApps) {
        const asset = app.assetAliases.find((entry) => entry.publicPath === url);

        if (asset) {
          req.url = `/plugin-assets/${app.alias}/${asset.source}`;
          break;
        }
      }
    }

    next();
  }

  return {
    name: 'landing-routes',
    configureServer(server) {
      server.middlewares.use((req, res, next) =>
        handleRequest({ req, res, next, appRouteTarget: 'spa' }),
      );
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) =>
        handleRequest({ req, res, next, appRouteTarget: 'static' }),
      );
    },
  };
}

export default defineConfig({
  plugins: [landingRoutesPlugin(), solid(), tailwindcss()],
  resolve: {
    alias: {
      '@src': resolve(import.meta.dirname, '../../src'),
      '@web': resolve(import.meta.dirname, '../../web'),
      '@plugins': resolve(import.meta.dirname, '../../plugins'),
    },
    dedupe: ['solid-js', 'solid-js/web'],
  },
  server: {
    host: process.env.LANDING_HOST?.trim() || '127.0.0.1',
    port: 4173,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        android: resolve(import.meta.dirname, 'android/index.html'),
        install: resolve(import.meta.dirname, 'install/index.html'),
        chat: resolve(import.meta.dirname, 'chat/index.html'),
      },
    },
  },
});
