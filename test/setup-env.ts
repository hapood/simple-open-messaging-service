// Runs before each spec in a fork. Each worker owns an ordinary cwd/data instance;
// its database is restored without touching any other worker or concurrent run.
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { inject } from 'vitest';
import { readDatabaseOptions } from '../src/common/runtime-secret.js';
import { dataDirectory } from '../src/common/data-directory.js';
import { resetE2EWorkerDatabase } from './database.js';
import { e2eWorkerDatabaseName } from './e2e-database-names.js';
import { prepareTestInstance } from './support/e2e-instance.js';
import type {} from './global-setup.js';

const { id, root } = inject('e2eRun');
const poolId = process.env.VITEST_POOL_ID;
if (!poolId) throw new Error('E2E setup requires a Vitest fork pool ID');
process.chdir(join(root, `worker-${poolId}`));
const url = readDatabaseOptions();
// Reset configuration altered by a previous spec, but preserve generated secrets
// (especially the pepper used by fixture hashes and federation subprocesses).
prepareTestInstance(process.cwd(), url);
rmSync(dataDirectory('admin_bootstrap_password'), { force: true });
await resetE2EWorkerDatabase(url, e2eWorkerDatabaseName(id, poolId));
