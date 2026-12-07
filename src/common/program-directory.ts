import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Resolve installed resources without depending on the instance working directory.
 * Source lives in src/common; builds may emit dist/src/common or dist/common.
 */
export function programRootFromModuleUrl(moduleUrl: string | URL): string {
  const moduleDirectory = dirname(fileURLToPath(moduleUrl));
  const sourceDirectory = dirname(moduleDirectory);
  const parentDirectory = dirname(sourceDirectory);
  return basename(sourceDirectory) === 'src' &&
    basename(parentDirectory) === 'dist'
    ? dirname(parentDirectory)
    : resolve(moduleDirectory, '../..');
}

const programRoot = programRootFromModuleUrl(import.meta.url);

/** Package metadata, bundled assets and migrations are immutable program resources. */
export function programDirectory(...segments: string[]): string {
  return join(programRoot, ...segments);
}
