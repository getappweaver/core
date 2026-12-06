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
import {
  createCompanionIconArchive,
  isCompanionIconArchiveTarget,
  isCompanionIconPath,
  serveCompanionIcon,
} from './companion-icons';
import {
  COMPANION_UI_BUNDLE,
  COMPANION_UI_MANIFEST,
  type loadCompanionUi,
} from './companion-ui';
import { verifyNip98Authorization } from './nip98-verify';
import type { WebSocketData } from './ws';

const KEY = 'web_companion_device_v1';
const ROOT = '/api/companion/';

const HTTP = new Set([
  '/api/health',
  '/api/commands',
  COMPANION_UI_MANIFEST,
  COMPANION_UI_BUNDLE,
]);

const random = () => randomBytes(32).toString('hex');
const MAX_DEVICES = 16;

type LinkedPhone = {
  publicKey: string;
  model: string | null;
  linkedAt: number | null;
  lastConnectedAt: number | null;
};

const deviceId = (key: string) =>
  createHash('sha256').update(key).digest('hex');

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
  ui: ReturnType<typeof loadCompanionUi>;
  root: string;
};

export function startCompanion({
  config,
  db,
  owner,
  route,
  websocket,
  socketData,
  ui,
  root,
}: CompanionProps) {
  const iconArchive = createCompanionIconArchive(root);
  const sockets = new Map<Bun.ServerWebSocket<WebSocketData>, LinkedPhone>();
  const upgrades = new WeakMap<WebSocketData, LinkedPhone>();

  const challenges = new Map<
    string,
    { device: LinkedPhone; expires: number }
  >();

  const ownerProofs = new Map<string, number>();
  let ticket: { secret: string; expires: number } | null = null;
  const registryKey = `${KEY}:${owner}`;
  const stored = getState(db, registryKey);

  const phones: LinkedPhone[] = stored?.startsWith('[')
    ? (JSON.parse(stored) as LinkedPhone[])
    : stored
      ? [
          {
            publicKey: stored,
            model: null,
            linkedAt: null,
            lastConnectedAt: null,
          },
        ]
      : [];

  const devices = new Map(
    phones.map((phone) => [deviceId(phone.publicKey), phone]),
  );

  function saveDevices(phones: Iterable<LinkedPhone>) {
    setState(db, registryKey, JSON.stringify([...phones]));
  }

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
          devices.size >= MAX_DEVICES ||
          devices.has(deviceId(publicKey)) ||
          !proof(
            publicKey,
            signature,
            `aw-enroll-v1\n${config.pin}\n${secret}\n${publicKey}`,
          )
        ) {
          return reject();
        }

        const model =
          'model' in body && typeof body.model === 'string'
            ? body.model.replace(/\p{C}/gu, '').trim().slice(0, 120) || null
            : null;

        const device = {
          publicKey,
          model,
          linkedAt: Date.now(),
          lastConnectedAt: null,
        };

        saveDevices([...devices.values(), device]);
        devices.set(deviceId(publicKey), device);
        ticket = null;

        return response(200, { ok: true });
      }

      if (target === `${ROOT}challenge` && req.method === 'POST') {
        const key = req.headers.get('X-AppWeaver-Device') ?? '';
        const device = devices.get(deviceId(key));

        if (!device) {
          return reject();
        }

        const now = Date.now();

        let outstanding = 0;
        for (const [nonce, challenge] of challenges) {
          if (challenge.expires <= now) {
            challenges.delete(nonce);
          } else if (challenge.device === device) {
            outstanding++;
          }
        }

        if (outstanding >= 16) {
          return response(429, { error: 'too_many_challenges' });
        }

        const nonce = random();

        challenges.set(nonce, { device, expires: now + 30_000 });

        return response(200, { nonce });
      }

      const icon = isCompanionIconPath(target);
      const archive = isCompanionIconArchiveTarget(target);

      if (
        req.method !== 'GET' ||
        (target !== '/ws' && !HTTP.has(target) && !icon && !archive)
      ) {
        return response(404, { error: 'not_found' });
      }

      const nonce = req.headers.get('X-AppWeaver-Nonce') ?? '';
      const signature = req.headers.get('X-AppWeaver-Proof') ?? '';
      const challenge = challenges.get(nonce);

      if (
        !challenge ||
        challenge.expires <= Date.now() ||
        !proof(
          challenge.device.publicKey,
          signature,
          `aw-request-v1\n${config.pin}\n${nonce}\nGET\n${target}`,
        )
      ) {
        return reject();
      }

      challenges.delete(nonce);

      if (archive) {
        return iconArchive(target);
      }

      if (icon) {
        return serveCompanionIcon(root, target);
      }

      if (target === COMPANION_UI_MANIFEST || target === COMPANION_UI_BUNDLE) {
        if (!ui) {
          return response(404, { error: 'companion_ui_unavailable' });
        }

        return target === COMPANION_UI_MANIFEST
          ? response(200, ui.manifest)
          : new Response(ui.bundle, {
              headers: {
                'Content-Type': 'application/octet-stream',
                'Cache-Control': 'no-store',
              },
            });
      }

      if (target !== '/ws') {
        return route(req);
      }

      const data = { ...socketData(), nip98Authenticated: true };
      upgrades.set(data, challenge.device);

      if (server.upgrade(req, { data })) {
        return;
      }

      return response(400, { error: 'upgrade_required' });
    },
    websocket: {
      ...websocket,
      open(ws) {
        const device = upgrades.get(ws.data);

        if (!device || devices.get(deviceId(device.publicKey)) !== device) {
          ws.close(1008, 'Device revoked');

          return;
        }

        device.lastConnectedAt = Date.now();
        saveDevices(devices.values());
        sockets.set(ws, device);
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
    const requested = new URL(req.url);
    const path = requested.pathname;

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
      return loopback ? response(200, { linked: devices.size > 0 }) : reject();
    }

    const managing =
      path === `${ROOT}devices` && ['GET', 'DELETE'].includes(req.method);

    const pairing =
      path === `${ROOT}pair` && ['POST', 'DELETE'].includes(req.method);

    if (managing || pairing) {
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

      const localPage =
        loopback &&
        ['localhost', '127.0.0.1', '[::1]'].includes(signed.hostname);

      const securePage =
        signed.protocol === 'https:' &&
        (origin === signed.origin ||
          (managing && req.method === 'GET' && origin === null));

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

    if (managing && req.method === 'GET') {
      return response(200, {
        devices: [...devices].map(
          ([id, { model, linkedAt, lastConnectedAt }]) => ({
            id,
            model,
            linkedAt,
            lastConnectedAt,
          }),
        ),
      });
    }

    if ((managing || pairing) && req.method === 'DELETE') {
      const ids = managing ? requested.searchParams.getAll('device') : [];

      if (
        !managing ||
        ids.length === 0 ||
        ids.length > MAX_DEVICES ||
        ids.some((id) => !hex.test(id))
      ) {
        return response(400, { error: 'Select linked phones to remove.' });
      }

      const selected = new Set(ids);
      const removed = new Set<LinkedPhone>();

      saveDevices(
        [...devices]
          .filter(([id]) => !selected.has(id))
          .map(([, device]) => device),
      );

      for (const id of selected) {
        const device = devices.get(id);

        if (device) {
          removed.add(device);
          devices.delete(id);
        }
      }

      ticket = null;
      for (const [nonce, challenge] of challenges) {
        if (removed.has(challenge.device)) {
          challenges.delete(nonce);
        }
      }

      for (const [socket, device] of sockets) {
        if (removed.has(device)) {
          sockets.delete(socket);
          socket.close(1008, 'Device revoked');
        }
      }

      return response(200, { ok: true });
    }

    if (path !== `${ROOT}pair` || req.method !== 'POST') {
      return response(404, { error: 'not_found' });
    }

    if (devices.size >= MAX_DEVICES) {
      return response(409, {
        error: 'Linked phone limit reached.',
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
