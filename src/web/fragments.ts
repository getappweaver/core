import { randomBytes } from 'node:crypto';

import { debug } from '@src/logger';

import { WEB_FRAGMENT_MAX_BYTES, type WebFragment } from './fragment-protocol';

type ReadFragment = (signal: AbortSignal) => WebFragment | Promise<WebFragment>;

const maxRegistered = 4096;
const maxInFlight = 8;
const readers = new Map<string, ReadFragment>();
let inFlight = 0;
const headers = { 'Cache-Control': 'no-store' };

/** Register one read-only page. Capture scope and pagination state on the host. */
export function registerWebFragment(read: ReadFragment): string {
  const id = randomBytes(16).toString('hex');
  const oldest = readers.keys().next().value;

  if (readers.size >= maxRegistered && oldest !== undefined) {
    readers.delete(oldest);
  }

  readers.set(id, read);

  return id;
}

/** Call only after authenticating the workspace owner or a linked device. */
export async function serveWebFragment(
  id: string,
  requestSignal: AbortSignal,
): Promise<Response> {
  const read = readers.get(id);

  if (!read) {
    return Response.json(
      { error: 'fragment_unavailable' },
      { status: 404, headers },
    );
  }

  if (inFlight >= maxInFlight) {
    return Response.json({ error: 'fragment_busy' }, { status: 429, headers });
  }

  readers.delete(id);
  readers.set(id, read);
  inFlight++;
  const started = performance.now();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(10_000)]);

  try {
    signal.throwIfAborted();
    const fragment = await read(signal);
    signal.throwIfAborted();
    const body = JSON.stringify(fragment);
    const bytes = Buffer.byteLength(body);

    debug('[web] Widget fragment prepared', {
      bytes,
      elapsedMs: Math.round(performance.now() - started),
    });

    if (bytes > WEB_FRAGMENT_MAX_BYTES) {
      return Response.json(
        { error: 'fragment_too_large' },
        { status: 413, headers },
      );
    }

    return new Response(body, {
      headers: {
        ...headers,
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
  } catch {
    return Response.json(
      { error: 'fragment_read_failed' },
      { status: signal.aborted ? 503 : 500, headers },
    );
  } finally {
    inFlight--;
  }
}
