import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';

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
  for (const bin of [
    'fipsctl',
    '/usr/local/bin/fipsctl',
    '/opt/homebrew/bin/fipsctl',
  ]) {
    try {
      const status = JSON.parse(command(bin, ['show', 'status'])) as {
        npub?: string;
        ipv6_addr?: string;
      };

      if (status.npub && status.ipv6_addr) {
        return { bin, npub: status.npub, host: status.ipv6_addr };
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
        '/dev/stdout',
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
