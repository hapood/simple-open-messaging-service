// Migrate one run-scoped template, then clone isolated databases for every worker/node.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { readDatabaseOptions } from '../src/common/runtime-secret.js';
import { testDatabaseOptions } from './support/e2e-database-config.js';
import {
  dropDatabase,
  recreateDatabaseFromTemplate,
  resetAndMigrateDatabase,
  ensureDatabase,
} from './database.js';
import { E2E_MAX_WORKERS } from './e2e-config.js';
import {
  e2eTemplateDatabaseName,
  e2eWorkerDatabaseName,
} from './e2e-database-names.js';
import { prepareTestInstance } from './support/e2e-instance.js';

declare module 'vitest' {
  export interface ProvidedContext {
    e2eRun: { id: string; root: string };
  }
}

export default async function globalSetup(
  project: TestProject,
): Promise<() => Promise<void>> {
  // The invocation working root owns data/startup.json and database_password.
  // Do not redirect reads to the program installation or a live instance.
  const base = readDatabaseOptions();
  const id = randomBytes(6).toString('hex');
  const root = mkdtempSync(join(tmpdir(), `soms-e2e-${id}-`));
  const templateDatabase = e2eTemplateDatabaseName(id);
  const runDatabases: string[] = [];
  const cleanup = async () => {
    for (const database of [...runDatabases].reverse())
      await dropDatabase(base, database);
    rmSync(root, { recursive: true, force: true });
  };
  try {
    const migrationRoot = join(root, 'migration');
    mkdirSync(migrationRoot, { mode: 0o700 });
    runDatabases.push(templateDatabase);
    const templateOptions = await ensureDatabase(base, templateDatabase);
    prepareTestInstance(migrationRoot, templateOptions);
    await resetAndMigrateDatabase(templateOptions, migrationRoot);

    // PostgreSQL cannot clone one template concurrently. Workers run in parallel
    // only after this deterministic clone sequence has finished.
    for (let index = 0; index < E2E_MAX_WORKERS; index++) {
      const poolId = String(index + 1);
      const workerDatabase = e2eWorkerDatabaseName(id, poolId);
      for (const database of [
        workerDatabase,
        ...(['a', 'b', 'c'] as const).map((node) =>
          e2eWorkerDatabaseName(id, poolId, node),
        ),
      ]) {
        runDatabases.push(database);
        await recreateDatabaseFromTemplate(base, database, templateDatabase);
      }
      prepareTestInstance(
        join(root, `worker-${poolId}`),
        testDatabaseOptions(base, workerDatabase),
      );
    }
    const { ensureCompiledEntry } = await import('./federation-harness.js');
    ensureCompiledEntry();
    project.provide('e2eRun', { id, root });
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
