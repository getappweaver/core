// ---------------------------------------------------------------------------
// src/nostr/relay-publish.ts — per-relay publish with nostr-tools Relay (logging-friendly)
// ---------------------------------------------------------------------------

import type { VerifiedEvent } from 'nostr-tools';
import { Relay } from 'nostr-tools';

export type PublishError = {
  type: 'error';
  message: string;
  code?: string;
  data?: unknown;
};

export type PublishSuccess = {
  type: 'success';
  result: string;
};

export type RelaySuccess = {
  relay: string;
  result: PublishSuccess;
};

export type RelayFailure = {
  relay: string;
  result: PublishError;
};

export type RelayResult = RelaySuccess | RelayFailure;

export function isRelaySuccess(r: RelayResult): r is RelaySuccess {
  return r.result.type === 'success';
}

export function isRelayFailure(r: RelayResult): r is RelayFailure {
  return r.result.type === 'error';
}

/**
 * Connect to each relay, publish the signed event, collect per-relay success or error.
 */
export async function publishSignedEventToRelays(
  relays: string[],
  signed: VerifiedEvent,
): Promise<RelayResult[]> {
  return publishSignedEventWithProgress({ relays, signed, onResult: null });
}

type PublishSignedEventWithProgressProps = {
  relays: string[];
  signed: VerifiedEvent;
  onResult: ((result: RelayResult) => void) | null;
  /** Optional deadline for both connecting and receiving a publish acknowledgement. */
  timeoutMs?: number;
};

export async function publishSignedEventWithProgress({
  relays,
  signed,
  onResult,
  timeoutMs,
}: PublishSignedEventWithProgressProps): Promise<RelayResult[]> {
  return Promise.all(
    relays.map(async (relay) => {
      const r = new Relay(relay);
      const controller = timeoutMs === undefined ? null : new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        const publish = async () => {
          await r.connect(
            controller ? { abort: controller.signal } : undefined,
          );

          controller?.signal.throwIfAborted();

          return r.publish(signed);
        };

        const result = controller
          ? await Promise.race([
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  const error = new Error(
                    `relay attempt timed out after ${timeoutMs} ms`,
                  );

                  reject(error);
                  controller.abort(error);
                }, timeoutMs);
              }),
              publish(),
            ])
          : await publish();

        const outcome: RelaySuccess = {
          relay,
          result: {
            type: 'success' as const,
            result,
          },
        };

        onResult?.(outcome);

        return outcome;
      } catch (err) {
        const outcome: RelayFailure = {
          relay,
          result: {
            type: 'error' as const,
            message: err instanceof Error ? err.message : String(err),
          },
        };

        onResult?.(outcome);

        return outcome;
      } finally {
        clearTimeout(timer);
        r.close();
      }
    }),
  );
}

export function summarizeRelayOutcomes(outcomes: RelayResult[]): {
  accepted: RelaySuccess[];
  rejected: { relay: string; error: string }[];
} {
  const accepted = outcomes.filter(isRelaySuccess);

  const rejected = outcomes.filter(isRelayFailure).map((o) => ({
    relay: o.relay,
    error: o.result.message,
  }));

  return { accepted, rejected };
}
