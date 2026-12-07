import { defineConfig } from 'vitest/config';
import { E2E_MAX_WORKERS } from './test/e2e-config.js';

// E2E tests. globalSetup applies the SQL baseline once; setupFiles (per worker)
// selects this run's isolated database before AppModule boots. Generous
// timeouts cover argon2 and real PostgreSQL round-trips.
export default defineConfig({
  test: {
    environment: 'node',
    // Working directories are process-local; worker threads cannot chdir.
    pool: 'forks',
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],
    // Each worker owns a PostgreSQL database. setup-env restores its migrated
    // baseline before every spec because Vitest reuses workers across files.
    // Bounding the pool keeps full-suite runs from starving double-node boots.
    maxWorkers: E2E_MAX_WORKERS,
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
});
