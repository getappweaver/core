import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
  X509Certificate,
} from 'node:crypto';
import { existsSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { join } from 'node:path';

import { nip19 } from 'nostr-tools';

import { writeRestartRequestedFile } from '@src/commands/bot/request-watch-restart';
import { getState, setState, type CoreDb } from '@src/db';
import { debug, log } from '@src/logger';

import {
  bindCompanionPort,
  discoverFips,
  discoverLan,
  maintainCompanionMeshPeer,
  provisionCompanionTls,
  TEST_MESH_PEER,
  type CompanionMeshPeer,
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
  loadCompanionUi,
  readCompanionSourceVersion,
} from './companion-ui';
import { webFragmentId } from './fragment-protocol';
import { serveWebFragment } from './fragments';
import { synthesizeNativePiper } from './native-tts';
import { verifyNip98Authorization } from './nip98-verify';
import {
  WEB_TRANSFER_DEFAULT_MAX_UPLOAD_BYTES,
  webDownloadTransferId,
  webUploadTransferId,
} from './transfer-protocol';
import { serveWebDownload, serveWebUpload } from './transfers';
import type { WebSocketData } from './ws';

const KEY = 'web_companion_device_v1';
const ROOT = '/api/companion/';
const MAX_SMALL_COMPANION_BODY_BYTES = 4096;
const MAX_PIPER_BODY_BYTES = 128 * 1024;
const MAX_PIPER_AUDIO_BYTES = 8 * 1024 * 1024;

const MAX_COMPANION_UPLOAD_BODY_BYTES =
  WEB_TRANSFER_DEFAULT_MAX_UPLOAD_BYTES + 1024 * 1024;

async function readSmallJsonBody(
  req: Request,
  maxBytes: number,
): Promise<unknown> {
  const declared = Number.parseInt(req.headers.get('Content-Length') ?? '', 10);

  if (Number.isFinite(declared) && declared > maxBytes) {
    return null;
  }

  if (!req.body) {
    return null;
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel();

      return null;
    }

    chunks.push(value);
  }

  const buffer = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(buffer)) as unknown;
  } catch {
    return null;
  }
}

const DEFAULT_TRANSIT = {
  enabled: true,
  hostname: 'test-us01.fips.network',
  udpPort: '2121',
  tcpPort: '443',
  npub: TEST_MESH_PEER.npub,
};

function readTransit(
  params: URLSearchParams,
  desktop: string,
): typeof DEFAULT_TRANSIT {
  const enabled = params.get('enabled');
  const hostname = (params.get('hostname') ?? '').trim().toLowerCase();
  const udpPort = (params.get('udpPort') ?? '').trim();
  const tcpPort = (params.get('tcpPort') ?? '').trim();

  const npub =
    hostname === DEFAULT_TRANSIT.hostname
      ? DEFAULT_TRANSIT.npub
      : (params.get('npub') ?? '').trim();

  const validPort = (port: string) =>
    !port ||
    (/^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535);

  if (
    enabled !== '1' ||
    !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(hostname) ||
    (!udpPort && !tcpPort) ||
    !validPort(udpPort) ||
    !validPort(tcpPort) ||
    npub === desktop ||
    !npub.startsWith('npub1') ||
    nip19.decode(npub).type !== 'npub'
  ) {
    throw new Error('Invalid transit settings');
  }

  return { enabled: true, hostname, udpPort, tcpPort, npub };
}

function transitPeer(
  settings: typeof DEFAULT_TRANSIT,
): CompanionMeshPeer | null {
  return settings.enabled
    ? {
        npub: settings.npub,
        udp: settings.udpPort
          ? `${settings.hostname}:${settings.udpPort}`
          : null,
        tcp: settings.tcpPort
          ? `${settings.hostname}:${settings.tcpPort}`
          : null,
      }
    : null;
}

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
  const fips = discoverFips();

  if (!fips) {
    return null;
  }

  const { host, npub, bin } = fips;
  const lan = discoverLan(bin);

  if (
    !isIPv6(host) ||
    !/^fd/i.test(host) ||
    host.includes('%') ||
    !/^npub1[023456789acdefghjklmnpqrstuvwxyz]{58}$/.test(npub) ||
    (lan &&
      (!/^[A-Za-z0-9.-]{1,253}:\d{1,5}$/.test(lan) ||
        !Number(lan.split(':')[1]) ||
        Number(lan.split(':')[1]) > 65535))
  ) {
    throw new Error('Invalid companion mesh listener configuration');
  }

  const { cert, key } = provisionCompanionTls(root, host);

  const leaf = new X509Certificate(cert);

  if (!leaf.checkIP(host) || Date.parse(leaf.validTo) <= Date.now()) {
    throw new Error(
      'Companion certificate requires the mesh IPv6 as an IP SAN',
    );
  }

  const pin = createHash('sha256').update(leaf.raw).digest('hex');

  return {
    host,
    npub,
    lan,
    pin,
    tls: { cert, key },
    meshPeerBin: bin,
  };
}

type CompanionProps = {
  config: NonNullable<ReturnType<typeof readCompanionConfig>>;
  db: CoreDb;
  owner: string;
  route: (request: Request) => Response | Promise<Response>;
  websocket: Bun.WebSocketHandler<WebSocketData>;
  socketData: () => WebSocketData;
  ui: ReturnType<typeof loadCompanionUi>;
  version: string;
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
  version,
  root,
}: CompanionProps) {
  let building = false;
  let activePiperRequests = 0;
  const canBuild = existsSync(join(root, 'scripts/build-companion-ui.ts'));
  const canRestart = process.env.APPWEAVER_WATCH_CHILD === '1';
  let servedUi = ui;

  const uiStatus = () => {
    const sourceVersion = readCompanionSourceVersion(root);
    const built = sourceVersion ? loadCompanionUi(root, sourceVersion) : null;

    const runningBuild =
      sourceVersion === version ? built : loadCompanionUi(root, version);

    if (runningBuild) {
      servedUi = runningBuild;
    }

    const newerSource =
      sourceVersion !== null &&
      sourceVersion.localeCompare(version, undefined, { numeric: true }) > 0;

    return {
      hostVersion: version,
      sourceVersion,
      builtVersion: built?.manifest.version ?? null,
      servedVersion: servedUi?.manifest.version ?? null,
      needsBuild: sourceVersion !== null && !built,
      needsRestart: newerSource,
      canBuild,
      canRestart,
      building,
    };
  };

  async function buildUi(): Promise<Response> {
    if (!canBuild || !readCompanionSourceVersion(root)) {
      return response(503, { error: 'UI build is unavailable on this host.' });
    }

    if (building) {
      return response(409, {
        error: 'A Companion UI build is already running.',
      });
    }

    building = true;
    try {
      const child = Bun.spawn({
        cmd: [process.execPath, 'run', 'web:companion:build'],
        cwd: root,
        env: {
          ...process.env,
          APPWEAVER_DEMO: '0',
          APPWEAVER_DEMO_EMBEDDED: '0',
        },
        stdin: 'ignore',
        stdout: 'inherit',
        stderr: 'inherit',
        timeout: 120_000,
      });

      if ((await child.exited) !== 0 || !uiStatus().builtVersion) {
        return response(500, {
          error: 'Companion UI build failed. See the host log.',
        });
      }

      building = false;

      return response(200, uiStatus());
    } catch {
      return response(500, {
        error: 'Could not start the Companion UI build.',
      });
    } finally {
      building = false;
    }
  }

  const trace = process.env.DEBUG === '1';
  function restartHost(): Response {
    if (!canRestart) {
      return response(503, { error: 'Restart AppWeaver from the host.' });
    }

    if (building) {
      return response(409, {
        error: 'Wait for the Companion UI build to finish.',
      });
    }

    setTimeout(() => {
      try {
        writeRestartRequestedFile();
      } catch (error) {
        log.error(`Failed to request Companion host restart: ${String(error)}`);
      }
    }, 1_000);

    return response(202, { ok: true });
  }

  let nextDebugConnectionId = 0;
  const iconArchive = createCompanionIconArchive(root);
  const sockets = new Map<Bun.ServerWebSocket<WebSocketData>, LinkedPhone>();
  const upgrades = new WeakMap<WebSocketData, LinkedPhone>();

  const challenges = new Map<
    string,
    { device: LinkedPhone; expires: number }
  >();

  const ownerProofs = new Map<string, number>();
  let ticket: { secret: string; expires: number } | null = null;
  const transitKey = `web_companion_transit_v1:${owner}`;
  const savedTransit = getState(db, transitKey);
  let transit = savedTransit
    ? (JSON.parse(savedTransit) as typeof DEFAULT_TRANSIT)
    : {
        ...DEFAULT_TRANSIT,
        enabled: config.npub !== DEFAULT_TRANSIT.npub,
      };
  let meshPeer = transitPeer(transit);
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

  const server = bindCompanionPort(db, (port) =>
    Bun.serve<WebSocketData>({
      hostname: config.host,
      port,
      tls: config.tls,
      maxRequestBodySize: MAX_COMPANION_UPLOAD_BODY_BYTES,
      fetch: async (req, server) => {
        const url = new URL(req.url);
        const target = url.pathname + url.search;

        const piperRequest =
          req.method === 'POST' && target === `${ROOT}piper/v1`;

        const fragmentId = webFragmentId(target);

        const downloadTransferId =
          req.method === 'GET' ? webDownloadTransferId(target) : null;

        const uploadTransferId =
          req.method === 'POST' ? webUploadTransferId(target) : null;

        const uiRequest =
          target === COMPANION_UI_MANIFEST || target === COMPANION_UI_BUNDLE;

        const uiStarted = trace && uiRequest ? performance.now() : null;

        if (req.headers.has('Origin')) {
          return reject();
        }

        if (target === `${ROOT}enroll` && req.method === 'POST') {
          const body = await readSmallJsonBody(
            req,
            MAX_SMALL_COMPANION_BODY_BYTES,
          );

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
            !proof(
              publicKey,
              signature,
              `aw-enroll-v1\n${config.pin}\n${secret}\n${publicKey}`,
            )
          ) {
            return reject();
          }

          const id = deviceId(publicKey);

          if (devices.has(id)) {
            ticket = null;

            return response(200, { ok: true });
          }

          if (devices.size >= MAX_DEVICES) {
            return response(409, { error: 'Linked phone limit reached.' });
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
          devices.set(id, device);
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
        const phoneStatus = req.method === 'GET' && target === `${ROOT}host-ui`;

        const phoneBuild =
          req.method === 'POST' && target === `${ROOT}host-ui/build`;

        const phoneRestart =
          req.method === 'POST' && target === `${ROOT}host-ui/restart`;

        if (
          !phoneStatus &&
          !phoneBuild &&
          !phoneRestart &&
          !piperRequest &&
          !uploadTransferId &&
          (req.method !== 'GET' ||
            (target !== '/ws' &&
              !HTTP.has(target) &&
              !icon &&
              !archive &&
              !fragmentId &&
              !downloadTransferId))
        ) {
          return response(404, { error: 'not_found' });
        }

        const nonce = req.headers.get('X-AppWeaver-Nonce') ?? '';
        const signature = req.headers.get('X-AppWeaver-Proof') ?? '';
        const challenge = challenges.get(nonce);

        if (
          !challenge ||
          devices.get(deviceId(challenge.device.publicKey)) !==
            challenge.device ||
          challenge.expires <= Date.now() ||
          !proof(
            challenge.device.publicKey,
            signature,
            `aw-request-v1\n${config.pin}\n${nonce}\n${req.method}\n${target}`,
          )
        ) {
          return reject();
        }

        challenges.delete(nonce);

        if (piperRequest) {
          if (activePiperRequests >= 4) {
            return response(429, {
              error: 'Piper is busy. Try again shortly.',
            });
          }

          activePiperRequests++;
          server.timeout(req, 90);

          try {
            const payload = await readSmallJsonBody(req, MAX_PIPER_BODY_BYTES);

            const text =
              payload && typeof payload === 'object' && 'text' in payload
                ? payload.text
                : null;

            if (
              typeof text !== 'string' ||
              !text.trim() ||
              text.length > 20_000
            ) {
              return response(400, { error: 'Invalid Piper speech text.' });
            }

            const audio = await synthesizeNativePiper({
              dmBotRoot: root,
              text,
              lengthScale: 1.2,
            });

            if (audio.size > MAX_PIPER_AUDIO_BYTES) {
              return response(413, { error: 'Piper audio is too large.' });
            }

            return new Response(audio, {
              headers: {
                'Content-Type': 'audio/wav',
                'Cache-Control': 'no-store',
              },
            });
          } catch {
            return response(503, {
              error: 'Piper synthesis failed. Check Piper setup on the host.',
            });
          } finally {
            activePiperRequests--;
          }
        }

        if (phoneStatus) {
          return response(200, uiStatus());
        }

        if (phoneBuild) {
          if (!uiStatus().needsBuild) {
            return response(200, uiStatus());
          }

          server.timeout(req, 130);

          return buildUi();
        }

        if (phoneRestart) {
          const state = uiStatus();

          if (state.needsBuild || !state.needsRestart) {
            return response(409, {
              error: 'No built Companion UI is waiting for a restart.',
            });
          }

          return restartHost();
        }

        if (fragmentId) {
          return serveWebFragment(fragmentId, req.signal);
        }

        if (downloadTransferId) {
          // Buffer-first media/downloads over imperfect FIPS links must not
          // be cut off by the default request deadline.
          server.timeout(req, 0);

          return serveWebDownload(downloadTransferId, req.signal);
        }

        if (uploadTransferId) {
          server.timeout(req, 120);

          return serveWebUpload(uploadTransferId, req);
        }

        if (archive) {
          return iconArchive(target);
        }

        if (icon) {
          return serveCompanionIcon(root, target);
        }

        if (uiRequest) {
          const ui = servedUi;
          const manifest = target === COMPANION_UI_MANIFEST;

          const transferId =
            !manifest && ui ? randomBytes(8).toString('hex') : null;

          if (uiStarted !== null) {
            debug('[companion] UI response prepared', {
              at: new Date().toISOString(),
              resource: manifest ? 'manifest' : 'bundle',
              status: ui ? 200 : 404,
              version: ui?.manifest.version ?? null,
              bundleBytes: ui?.manifest.size ?? null,
              ...(transferId && { transferId }),
              elapsedMs: Math.round(performance.now() - uiStarted),
            });
          }

          if (!ui) {
            return response(404, { error: 'companion_ui_unavailable' });
          }

          return manifest
            ? response(200, ui.manifest)
            : new Response(ui.bundle, {
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'Cache-Control': 'no-store',
                  ...(transferId && { 'X-AppWeaver-UI-Transfer': transferId }),
                },
              });
        }

        if (target !== '/ws') {
          return route(req);
        }

        const data: WebSocketData = {
          ...socketData(),
          nip98Authenticated: true,
          ...(trace && { companionDebugId: ++nextDebugConnectionId }),
        };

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

          if (trace) {
            debug('[companion] WebSocket opened', {
              at: new Date().toISOString(),
              connection: ws.data.companionDebugId,
            });
          }

          websocket.open?.(ws);
        },
        message(ws, message) {
          if (sockets.has(ws)) {
            websocket.message(ws, message);
          }
        },
        drain(ws) {
          if (trace) {
            debug('[companion] WebSocket drain', {
              at: new Date().toISOString(),
              connection: ws.data.companionDebugId,
              bufferedBytes: ws.getBufferedAmount(),
            });
          }

          return websocket.drain?.(ws);
        },
        close(ws, code, reason) {
          sockets.delete(ws);

          if (trace) {
            debug('[companion] WebSocket closed', {
              at: new Date().toISOString(),
              connection: ws.data.companionDebugId,
              code,
            });
          }

          websocket.close?.(ws, code, reason);
        },
      },
    }),
  );

  log.info(`Android companion TLS: https://[${config.host}]:${server.port}`);

  const checkMeshPeer = maintainCompanionMeshPeer(
    config.meshPeerBin,
    () => meshPeer,
  );

  return (
    req: Request,
    remote: string | undefined,
  ): Response | Promise<Response> | null => {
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
        expectedPubkey: owner,
      }).ok
    ) {
      return reject();
    }

    if (path === `${ROOT}pair` && req.method === 'GET') {
      return loopback ? response(200, { linked: devices.size > 0 }) : reject();
    }

    const managing =
      path === `${ROOT}devices` && ['GET', 'DELETE'].includes(req.method);

    const configuring = path === `${ROOT}transit` && req.method === 'POST';
    const readingUi = path === `${ROOT}host-ui` && req.method === 'GET';
    const buildingUi = path === `${ROOT}host-ui/build` && req.method === 'POST';

    const restarting =
      path === `${ROOT}host-ui/restart` && req.method === 'POST';

    const pairing =
      path === `${ROOT}pair` && ['POST', 'DELETE'].includes(req.method);

    if (
      managing ||
      pairing ||
      configuring ||
      readingUi ||
      buildingUi ||
      restarting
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

      const localPage =
        loopback &&
        ['localhost', '127.0.0.1', '[::1]'].includes(signed.hostname);

      const securePage =
        signed.protocol === 'https:' &&
        (origin === signed.origin ||
          ((managing || readingUi) && req.method === 'GET' && origin === null));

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

    if (readingUi) {
      return response(200, uiStatus());
    }

    if (buildingUi) {
      return buildUi();
    }

    if (restarting) {
      return restartHost();
    }

    if (managing && req.method === 'GET') {
      return response(200, {
        transit,
        hostUi: uiStatus(),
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

    if (configuring) {
      let updated: typeof transit;
      try {
        updated =
          requested.searchParams.get('enabled') === '0'
            ? { ...transit, enabled: false }
            : readTransit(requested.searchParams, config.npub);
      } catch {
        return response(400, {
          error:
            'Enter a valid hostname, FIPS public key and at least one port (1–65535).',
        });
      }

      setState(db, transitKey, JSON.stringify(updated));
      transit = updated;
      meshPeer = transitPeer(transit);
      ticket = null;
      void checkMeshPeer();

      return response(200, { transit });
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

    ticket = { secret: random(), expires: Date.now() + 120_000 };

    return response(200, {
      type: 'appweaver-enroll',
      version: 1,
      npub: config.npub,
      mesh: config.host,
      port: server.port,
      lanEndpoint: config.lan,
      meshPeer,
      pin: config.pin,
      secret: ticket.secret,
      expires: ticket.expires,
    });
  };
}
