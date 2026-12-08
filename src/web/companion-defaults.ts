import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { getState, setState, type CoreDb } from '@src/db';
import { log } from '@src/logger';

const ENABLED_KEY = 'web_companion_enabled';
const PORT_KEY = 'web_companion_port';
const FIRST_PORT = 6663;
const LAST_PORT = 6672;

export function isCompanionEnabled(db: CoreDb): boolean {
  return getState(db, ENABLED_KEY) !== '0';
}

export function setCompanionEnabled(db: CoreDb, enabled: boolean): void {
  setState(db, ENABLED_KEY, enabled ? '1' : '0');
}

export function bindCompanionPort<T>(db: CoreDb, bind: (port: number) => T): T {
  const saved = Number(getState(db, PORT_KEY));

  const ports = Array.from(
    { length: LAST_PORT - FIRST_PORT + 1 },
    (_, i) => FIRST_PORT + i,
  );

  if (ports.includes(saved)) {
    ports.unshift(...ports.splice(ports.indexOf(saved), 1));
  }

  for (const port of ports) {
    let server: T;
    try {
      server = bind(port);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'EADDRINUSE') {
        throw error;
      }

      continue;
    }

    if (port !== saved) {
      try {
        setState(db, PORT_KEY, String(port));
      } catch (error) {
        log.warn(
          `Could not remember Android Companion port ${port}: ${String(error)}`,
        );
      }
    }

    return server;
  }

  throw new Error(
    `Android Companion ports ${FIRST_PORT}–${LAST_PORT} are all in use on the FIPS address.`,
  );
}

export const FIPSCTL_CANDIDATES = [
  'fipsctl',
  '/usr/local/bin/fipsctl',
  '/opt/homebrew/bin/fipsctl',
] as const;

export type CompanionMeshPeer = {
  npub: string;
  udp: string | null;
  tcp: string | null;
};

export const TEST_MESH_PEER: CompanionMeshPeer = {
  npub: 'npub1qmc3cvfz0yu2hx96nq3gp55zdan2qclealn7xshgr448d3nh6lks7zel98',
  udp: 'test-us01.fips.network:2121',
  tcp: 'test-us01.fips.network:443',
};
const exec = promisify(execFile);

export function maintainCompanionMeshPeer(
  bin: string,
  getPeer: () => CompanionMeshPeer | null,
) {
  let previous: CompanionMeshPeer | null = null;
  let next = 0;
  let pending = false;
  let failed = false;

  const check = async () => {
    if (pending) {
      return;
    }

    const peer = getPeer();

    if (!peer) {
      return;
    }

    const transports = (['udp', 'tcp'] as const).filter((type) => peer[type]);

    if (!transports.length) {
      return;
    }

    if (peer !== previous) {
      previous = peer;
      next = 0;
      failed = false;
    }

    pending = true;
    try {
      const { stdout } = await exec(bin, ['show', 'peers'], { timeout: 3000 });

      const { peers } = JSON.parse(stdout) as {
        peers: { npub: string; connectivity: string }[];
      };

      if (peer !== getPeer()) {
        return;
      }

      if (
        peers.some(
          (entry) =>
            entry.npub === peer.npub && entry.connectivity === 'connected',
        )
      ) {
        next = 0;
      } else {
        const type = transports[next];
        next = (next + 1) % transports.length;
        const endpoint = peer[type];

        if (!endpoint) {
          return;
        }

        await exec(bin, ['connect', peer.npub, endpoint, type], {
          timeout: 3000,
        });
      }

      failed = false;
    } catch {
      if (!failed) {
        log.warn(
          `Could not request FIPS peering with ${peer.npub}; will retry.`,
        );
      }

      failed = true;
    } finally {
      pending = false;
    }
  };

  void check();
  setInterval(() => void check(), 60_000).unref();

  return check;
}

function command(
  name: string,
  args: string[],
  input: string | undefined = undefined,
) {
  return execFileSync(name, args, {
    input,
    encoding: 'utf8',
    timeout: 3000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export function discoverFips() {
  for (const bin of FIPSCTL_CANDIDATES) {
    try {
      const status = JSON.parse(command(bin, ['show', 'status'])) as {
        npub?: string;
        ipv6_addr?: string;
        persistent?: boolean;
        tun_state?: string;
      };

      if (status.npub && status.ipv6_addr) {
        return {
          bin,
          npub: status.npub,
          host: status.ipv6_addr,
          persistent: status.persistent ?? null,
          tunnel: status.tun_state ?? null,
        };
      }
    } catch {
      /* Try standard installation locations if PATH is incomplete. */
    }
  }

  return null;
}

export function discoverLan(bin: string): string {
  try {
    const { transports } = JSON.parse(command(bin, ['show', 'transports'])) as {
      transports: { type: string; state: string; local_addr: string }[];
    };

    const endpoints = transports.filter(
      (item) =>
        item.type === 'udp' &&
        item.state === 'up' &&
        /^\d+\.\d+\.\d+\.\d+:\d+$/.test(item.local_addr),
    );

    const endpoint =
      endpoints.find((item) => item.local_addr.endsWith(':2121')) ??
      (endpoints.length === 1 ? endpoints[0] : undefined);

    if (!endpoint) {
      return '';
    }

    const [host, port] = endpoint.local_addr.split(':');
    const interfaces = networkInterfaces();

    const macInterface =
      process.platform === 'darwin'
        ? command('/sbin/route', ['-n', 'get', 'default']).match(
            /interface:\s*(\S+)/,
          )?.[1]
        : undefined;

    const candidates = (
      macInterface
        ? (interfaces[macInterface] ?? [])
        : Object.values(interfaces).flatMap((items) => items ?? [])
    ).filter((item) => item.family === 'IPv4' && !item.internal);

    if (host !== '0.0.0.0') {
      return candidates.some((item) => item.address === host)
        ? endpoint.local_addr
        : '';
    }

    return candidates.length === 1 ? `${candidates[0].address}:${port}` : '';
  } catch {
    return '';
  }
}

export function provisionCompanionTls(root: string, host: string) {
  if (!isIPv6(host) || !/^fd[0-9a-f:]+$/i.test(host)) {
    throw new Error('Expected a FIPS IPv6 address');
  }

  const directory = join(root, '.appweaver', 'companion-tls');

  const path = join(
    directory,
    `${new URL(`https://[${host}]`).hostname.slice(1, -1).replaceAll(':', '_')}.pem`,
  );

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let pem: string;
  try {
    pem = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }

    const config = `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=AppWeaver Companion\n[ext]\nsubjectAltName=IP:${host}\n`;

    const generated = Bun.spawnSync(
      [
        'openssl',
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-sha256',
        '-nodes',
        '-days',
        '3650',
        '-config',
        '/dev/stdin',
        '-keyout',
        // OpenSSL must write to stdout directly; reopening /dev/stdout can fail on Bun's Linux socket.
        '-',
      ],
      { stdin: Buffer.from(config), stderr: 'pipe', timeout: 5000 },
    );

    if (generated.exitCode !== 0) {
      throw new Error('OpenSSL could not generate the companion TLS identity');
    }

    pem = generated.stdout.toString();

    if (
      !pem.includes('-----END CERTIFICATE-----') ||
      !pem.includes('PRIVATE KEY-----')
    ) {
      throw new Error('OpenSSL did not generate a companion TLS identity');
    }

    try {
      writeFileSync(path, pem, { mode: 0o600, flag: 'wx' });
    } catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw writeError;
      }

      pem = readFileSync(path, 'utf8');
    }
  }

  const cert = pem.match(
    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/,
  )?.[0];

  const key = pem.match(
    /-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA )?PRIVATE KEY-----/,
  )?.[0];

  if (!cert || !key) {
    throw new Error('Invalid saved companion TLS identity');
  }

  return { cert, key };
}
