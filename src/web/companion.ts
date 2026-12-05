import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
  X509Certificate,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIPv6 } from 'node:net';

import { getState, setState, type CoreDb } from '@src/db';
import { log } from '@src/logger';

import {
  discoverFips,
  discoverLan,
  provisionCompanionTls,
} from './companion-defaults';
import { verifyNip98Authorization } from './nip98-verify';
import type { WebSocketData } from './ws';

const KEY = 'web_companion_device_v1';
const ROOT = '/api/companion/';
const HTTP = new Set(['/api/health', '/api/commands']);
const random = () => randomBytes(32).toString('hex');

const response = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const reject = () => response(401, { error: 'unauthorized' });
const hex = /^[a-f0-9]{64}$/;

function proof(key: string, signature: string, payload: string): boolean {
  if (
    !/^[A-Za-z0-9+/=]{1,200}$/.test(key) ||
    !/^[A-Za-z0-9+/=]{1,128}$/.test(signature)
  ) {
    return false;
  }

  try {
    const publicKey = createPublicKey({
      key: Buffer.from(key, 'base64'),
      type: 'spki',
      format: 'der',
    });

    return (
      publicKey.asymmetricKeyType === 'ec' &&
      publicKey.asymmetricKeyDetails?.namedCurve === 'prime256v1' &&
      publicKey.export({ type: 'spki', format: 'der' }).toString('base64') ===
        key &&
      verify(
        'sha256',
        Buffer.from(payload),
        publicKey,
        Buffer.from(signature, 'base64'),
      )
    );
  } catch {
    return false;
  }
}

export function readCompanionConfig(root: string) {
  if (process.env.BOT_COMPANION_ENABLED === '0') {
    return null;
  }

  const fips =
    process.env.BOT_COMPANION_HOST && process.env.BOT_COMPANION_NPUB
      ? null
      : discoverFips();

  const host = process.env.BOT_COMPANION_HOST?.trim() || fips?.host;
  const npub = process.env.BOT_COMPANION_NPUB?.trim() || fips?.npub;

  if (!host || !npub) {
    return null;
  }

  const lan =
    process.env.BOT_COMPANION_LAN?.trim() ??
    (fips ? discoverLan(fips.bin) : '');

  const port = Number(process.env.BOT_COMPANION_PORT ?? '6663');
  const certPath = process.env.BOT_COMPANION_TLS_CERT;
  const keyPath = process.env.BOT_COMPANION_TLS_KEY;

  if (
    !isIPv6(host) ||
    !/^fd/i.test(host) ||
    host.includes('%') ||
    !/^npub1[023456789acdefghjklmnpqrstuvwxyz]{58}$/.test(npub) ||
    (lan &&
      (!/^[A-Za-z0-9.-]{1,253}:\d{1,5}$/.test(lan) ||
        !Number(lan.split(':')[1]) ||
        Number(lan.split(':')[1]) > 65535)) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    Boolean(certPath) !== Boolean(keyPath)
  ) {
    throw new Error('Invalid companion mesh listener configuration');
  }

  const { cert, key } =
    certPath && keyPath
      ? {
          cert: readFileSync(certPath, 'utf8'),
          key: readFileSync(keyPath, 'utf8'),
        }
      : provisionCompanionTls(root, host);

  const leaf = new X509Certificate(cert);

  if (!leaf.checkIP(host) || Date.parse(leaf.validTo) <= Date.now()) {
    throw new Error(
      'Companion certificate requires the mesh IPv6 as an IP SAN',
    );
  }

  const pin = createHash('sha256').update(leaf.raw).digest('hex');

  return { host, port, npub, lan, pin, tls: { cert, key } };
}

type CompanionProps = {
  config: NonNullable<ReturnType<typeof readCompanionConfig>>;
  db: CoreDb;
  owner: string;
  route: (request: Request) => Response | Promise<Response>;
  websocket: Bun.WebSocketHandler<WebSocketData>;
  socketData: () => WebSocketData;
};

export function startCompanion({
  config,
  db,
  owner,
  route,
  websocket,
  socketData,
}: CompanionProps) {
  const sockets = new Set<Bun.ServerWebSocket<WebSocketData>>();
  const challenges = new Map<string, number>();
  const ownerProofs = new Map<string, number>();
  let ticket: { secret: string; expires: number } | null = null;
  const registryKey = `${KEY}:${owner}`;

  const server = Bun.serve<WebSocketData>({
    hostname: config.host,
    port: config.port,
    tls: config.tls,
    maxRequestBodySize: 4096,
    fetch: async (req, server) => {
      const url = new URL(req.url);
      const target = url.pathname + url.search;

      if (req.headers.has('Origin')) {
        return reject();
      }

      if (target === `${ROOT}enroll` && req.method === 'POST') {
        const body: unknown = await req.json().catch(() => null);

        if (
          !body ||
          typeof body !== 'object' ||
          !('secret' in body) ||
          !('publicKey' in body) ||
          !('signature' in body)
        ) {
          return reject();
        }

        const { secret, publicKey, signature } = body;

        // The validation, registry write and ticket consumption are synchronous.
        if (
          !ticket ||
          ticket.expires <= Date.now() ||
          typeof secret !== 'string' ||
          !hex.test(secret) ||
          !timingSafeEqual(
            Buffer.from(secret, 'hex'),
            Buffer.from(ticket.secret, 'hex'),
          ) ||
          typeof publicKey !== 'string' ||
          typeof signature !== 'string' ||
          getState(db, registryKey) ||
          !proof(
            publicKey,
            signature,
            `aw-enroll-v1\n${config.pin}\n${secret}\n${publicKey}`,
          )
        ) {
          return reject();
        }

        setState(db, registryKey, publicKey);
        ticket = null;

        return response(200, { ok: true });
      }

      const key = getState(db, registryKey);

      if (target === `${ROOT}challenge` && req.method === 'POST') {
        if (!key || req.headers.get('X-AppWeaver-Device') !== key) {
          return reject();
        }

        const now = Date.now();

        for (const [nonce, expires] of challenges) {
          if (expires <= now) {
            challenges.delete(nonce);
          }
        }

        if (challenges.size >= 128) {
          return response(429, { error: 'too_many_challenges' });
        }

        const nonce = random();

        challenges.set(nonce, now + 30_000);

        return response(200, { nonce });
      }

      if (req.method !== 'GET' || (target !== '/ws' && !HTTP.has(target))) {
        return response(404, { error: 'not_found' });
      }

      const nonce = req.headers.get('X-AppWeaver-Nonce') ?? '';
      const signature = req.headers.get('X-AppWeaver-Proof') ?? '';
      const expires = challenges.get(nonce) ?? 0;

      if (
        !key ||
        expires <= Date.now() ||
        !proof(
          key,
          signature,
          `aw-request-v1\n${config.pin}\n${nonce}\nGET\n${target}`,
        )
      ) {
        return reject();
      }

      challenges.delete(nonce);

      if (target !== '/ws') {
        return route(req);
      }

      if (
        server.upgrade(req, {
          data: { ...socketData(), nip98Authenticated: true },
        })
      ) {
        return;
      }

      return response(400, { error: 'upgrade_required' });
    },
    websocket: {
      ...websocket,
      open(ws) {
        if (!getState(db, registryKey)) {
          ws.close(1008, 'Device revoked');

          return;
        }

        sockets.add(ws);
        websocket.open?.(ws);
      },
      message(ws, message) {
        if (sockets.has(ws)) {
          websocket.message(ws, message);
        }
      },
      close(ws, code, reason) {
        sockets.delete(ws);
        websocket.close?.(ws, code, reason);
      },
    },
  });

  log.info(`Android companion TLS: https://[${config.host}]:${server.port}`);

  return (req: Request, remote: string | undefined): Response | null => {
    const path = new URL(req.url).pathname;

    if (!path.startsWith(ROOT)) {
      return null;
    }

    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
      remote ?? '',
    );

    const origin = req.headers.get('Origin');

    const authorization = req.headers.get('Authorization');

    if (
      !verifyNip98Authorization({
        authorizationHeader: authorization,
        pathname: path,
        requestMethod: req.method,
        masterPubkey: owner,
      }).ok
    ) {
      return reject();
    }

    if (path === `${ROOT}pair` && req.method === 'GET') {
      return loopback
        ? response(200, { linked: Boolean(getState(db, registryKey)) })
        : reject();
    }

    if (
      path === `${ROOT}pair` &&
      (req.method === 'POST' || req.method === 'DELETE')
    ) {
      const now = Date.now();
      for (const [id, expires] of ownerProofs) {
        if (expires <= now) {
          ownerProofs.delete(id);
        }
      }

      const event = JSON.parse(
        atob(authorization!.slice('Nostr '.length).trim()),
      ) as {
        id: string;
        tags: string[][];
      };

      const signed = new URL(event.tags.find(([name]) => name === 'url')![1]);
      const requested = new URL(req.url);

      const localPage =
        loopback &&
        ['localhost', '127.0.0.1', '[::1]'].includes(signed.hostname);

      const securePage =
        signed.protocol === 'https:' && origin === signed.origin;

      if (
        (!localPage && !securePage) ||
        signed.search !== requested.search ||
        !signed.searchParams.get('nonce') ||
        (origin !== null && origin !== signed.origin) ||
        ownerProofs.has(event.id)
      ) {
        return reject();
      }

      ownerProofs.set(event.id, now + 121_000);
    }

    if (path === `${ROOT}pair` && req.method === 'DELETE') {
      setState(db, registryKey, '');
      ticket = null;
      challenges.clear();
      for (const socket of sockets) {
        socket.close(1008, 'Device revoked');
      }

      sockets.clear();

      return response(200, { ok: true });
    }

    if (path !== `${ROOT}pair` || req.method !== 'POST') {
      return response(404, { error: 'not_found' });
    }

    if (getState(db, registryKey)) {
      return response(409, {
        error: 'Device already linked; remove it first.',
      });
    }

    ticket = { secret: random(), expires: Date.now() + 120_000 };

    return response(200, {
      type: 'appweaver-enroll',
      version: 1,
      npub: config.npub,
      mesh: config.host,
      port: config.port,
      lanEndpoint: config.lan,
      pin: config.pin,
      secret: ticket.secret,
      expires: ticket.expires,
    });
  };
}
