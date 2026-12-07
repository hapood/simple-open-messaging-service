import { readFileSync } from 'node:fs';
import { programDirectory } from './program-directory.js';

/**
 * Server version, read once at module load from the installed program's package.json.
 * Independent of the instance's working directory. Cached at import time
 * because client compatibility and federation discovery can be requested repeatedly. Falls back
 * to 'unknown' rather than crashing the process when the package metadata is unavailable.
 */
export const SERVER_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(
      readFileSync(programDirectory('package.json'), 'utf8'),
    );
    return typeof pkg.version === 'string' && pkg.version
      ? pkg.version
      : 'unknown';
  } catch {
    return 'unknown';
  }
})();
