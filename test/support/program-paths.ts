import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// This module is also emitted under .e2e-build/test/support. Both source and
// compiled harnesses must resolve resources from the installation, not node cwd.
const containingRoot = fileURLToPath(new URL('../../', import.meta.url));
export const E2E_PROGRAM_ROOT =
  basename(containingRoot.replace(/\/$/, '')) === '.e2e-build'
    ? dirname(containingRoot.replace(/\/$/, ''))
    : containingRoot;
export const FEDERATION_APP_MAIN = join(
  E2E_PROGRAM_ROOT,
  '.e2e-build/test/federation-app.main.js',
);
