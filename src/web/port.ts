export const DEFAULT_PORT = 5551;

export function resolvePort(explicit?: number): number {
  const fromEnv = process.env.BOT_WEB_PORT;

  if (fromEnv !== undefined && fromEnv !== '') {
    const n = Number.parseInt(fromEnv, 10);

    if (!Number.isNaN(n) && n > 0 && n < 65536) {
      return n;
    }
  }

  return explicit ?? DEFAULT_PORT;
}
