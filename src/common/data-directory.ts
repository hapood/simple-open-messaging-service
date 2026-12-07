import { join } from 'node:path';

/** Mutable state and instance configuration always belong to the working directory. */
export function dataDirectory(...segments: string[]): string {
  return join(process.cwd(), 'data', ...segments);
}

/** Persistent credentials and identity files share the instance data directory. */
export const configDirectory = dataDirectory;
