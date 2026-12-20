import { z } from 'zod';

import type { AcpStdioLaunchSchema } from '@src/capabilities/acp-profile.v1';

const RpcId = z.union([z.string(), z.number()]);

const RpcMessage = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: RpcId.optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number() }).optional(),
});

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

function spawnAgent(launch: z.infer<typeof AcpStdioLaunchSchema>, cwd: string) {
  const env: Record<string, string> = {};

  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemRoot',
    'TEMP',
    'TMP',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'XDG_STATE_HOME',
  ]) {
    const value = process.env[key];

    if (value !== undefined) {
      env[key] = value;
    }
  }

  return Bun.spawn([launch.executable, ...launch.args], {
    cwd,
    env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
  });
}

const MAX_FRAME = 4 * 1024 * 1024;

export type AcpRequestHandlerResult =
  { handled: true; result: unknown } | { handled: false };

export class AcpStdioClient {
  private readonly child: ReturnType<typeof spawnAgent>;
  private readonly pending = new Map<number, PendingRequest>();
  private lastId = 0;
  private closed = false;
  onUpdate: ((params: unknown) => void) | null = null;
  onRequest:
    | ((
        method: string,
        params: unknown,
      ) => Promise<AcpRequestHandlerResult> | AcpRequestHandlerResult)
    | null = null;

  constructor(launch: z.infer<typeof AcpStdioLaunchSchema>, cwd: string) {
    this.child = spawnAgent(launch, cwd);
    void this.read().catch(() => this.close('ACP connection failed.'));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private write(message: Record<string, unknown>): void {
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`,
    );

    this.child.stdin.flush();
  }

  notify(method: string, params: object): void {
    if (this.closed) {
      return;
    }

    try {
      this.write({ method, params });
    } catch {
      this.close('ACP connection failed.');
    }
  }

  request(method: string, params: object): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error('ACP connection is closed.'));

        return;
      }

      const id = ++this.lastId;

      const timer = setTimeout(
        () => this.close(`ACP ${method} timed out.`),
        method === 'session/prompt' ? 30 * 60_000 : 20_000,
      );

      this.pending.set(id, { resolve, reject, timer });

      try {
        this.write({ id, method, params });
      } catch {
        this.close('ACP connection failed.');
      }
    });
  }

  close(reason = 'ACP connection was closed.'): void {
    if (this.closed) {
      return;
    }

    this.closed = true;

    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }

    this.pending.clear();

    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGKILL');
    }
  }

  private async read(): Promise<void> {
    const reader = this.child.stdout.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';

    try {
      while (!this.closed) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        for (
          let index = buffer.indexOf('\n');
          index !== -1;
          index = buffer.indexOf('\n')
        ) {
          if (index > MAX_FRAME) {
            throw new Error('ACP message too large.');
          }

          const line = buffer.slice(0, index);

          buffer = buffer.slice(index + 1);
          this.receive(RpcMessage.parse(JSON.parse(line)));
        }

        if (buffer.length > MAX_FRAME) {
          throw new Error('ACP message too large.');
        }
      }
    } finally {
      reader.releaseLock();
      this.close('ACP connection ended.');
    }
  }

  private receive(message: z.infer<typeof RpcMessage>): void {
    if (message.method !== undefined) {
      if (message.id !== undefined) {
        const requestId = message.id;
        const method = message.method;

        const sendFallback = () => {
          if (this.closed) {
            return;
          }

          this.write(
            method === 'session/request_permission'
              ? { id: requestId, result: { outcome: { outcome: 'cancelled' } } }
              : {
                  id: requestId,
                  error: { code: -32601, message: 'Method not supported' },
                },
          );
        };

        if (!this.onRequest) {
          sendFallback();

          return;
        }

        void Promise.resolve(this.onRequest(method, message.params))
          .then((outcome) => {
            if (this.closed) {
              return;
            }

            if (outcome.handled) {
              this.write({ id: requestId, result: outcome.result });
            } else {
              sendFallback();
            }
          })
          .catch(() => {
            sendFallback();
          });
      } else if (message.method === 'session/update') {
        this.onUpdate?.(message.params);
      }

      return;
    }

    if (typeof message.id !== 'number') {
      return;
    }

    const pending = this.pending.get(message.id);

    if (!pending) {
      return;
    }

    this.pending.delete(message.id);
    clearTimeout(pending.timer);

    if (message.error) {
      pending.reject(
        new Error(
          message.error.code === -32000
            ? 'ACP authentication required. Sign in using the agent CLI.'
            : `ACP agent returned error ${message.error.code}.`,
        ),
      );
    } else {
      pending.resolve(message.result);
    }
  }
}
