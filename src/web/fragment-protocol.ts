import { z } from 'zod';

import { WebNodeSchema } from './ui-schema';

export const WEB_FRAGMENT_MAX_BYTES = 256 * 1024;
const prefix = '/api/web-fragments/v1/';
const idPattern = /^[a-f0-9]{32}$/;

export const WebFragmentSchema = z.object({ nodes: z.array(WebNodeSchema) });
export type WebFragment = z.infer<typeof WebFragmentSchema>;

export function webFragmentTarget(id: string): string {
  if (!idPattern.test(id)) {
    throw new Error('Invalid widget fragment ID');
  }

  return prefix + id;
}

export function webFragmentId(target: string): string | null {
  const id = target.slice(prefix.length);

  return target.startsWith(prefix) && idPattern.test(id) ? id : null;
}
