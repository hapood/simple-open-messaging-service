import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { RESTORE_SYSTEM_ACCOUNT_SQL } from './support/database-baseline.js';
import { E2E_PROGRAM_ROOT } from './support/program-paths.js';
import { join } from 'node:path';

import {
  testDatabaseOptions,
  type TestDatabaseOptions,
} from './support/e2e-database-config.js';

export async function ensureDatabase(
  base: TestDatabaseOptions,
  database: string,
): Promise<TestDatabaseOptions> {
  const client = new Client(testDatabaseOptions(base, 'postgres'));
  await client.connect();
  try {
    const exists = await client.query<{ datallowconn: boolean }>(
      'SELECT datallowconn FROM pg_database WHERE datname = $1',
      [database],
    );
    if (exists.rowCount === 0) {
      if (!/^[a-zA-Z0-9_]+$/.test(database)) {
        throw new Error(`unsafe test database name: ${database}`);
      }
      await client.query(`CREATE DATABASE "${database}"`);
    }
    // A previously interrupted template clone may have exited after closing
    // the connection gate but before its finally block reopened it. Avoid an
    // unnecessary ALTER on prepared worker databases because PostgreSQL may
    // transiently expose a clone target as invalid while CREATE DATABASE is
    // still completing in global setup.
    if (exists.rows[0]?.datallowconn === false) {
      await client.query(`ALTER DATABASE "${database}" ALLOW_CONNECTIONS true`);
    }
  } finally {
    await client.end();
  }
  return testDatabaseOptions(base, database);
}

/**
 * Restore the mutable contents of a prepared worker database before Vitest
 * imports a spec file. The migration ledger and the local namespace sentinel
 * are schema baseline; every other public-table row belongs to a previous spec.
 */
export async function resetE2EWorkerDatabase(
  options: TestDatabaseOptions,
  expectedDatabase: string,
): Promise<void> {
  const client = new Client(options);
  await client.connect();
  try {
    const current = await client.query<{ current_database: string }>(
      'SELECT current_database()',
    );
    if (current.rows[0]?.current_database !== expectedDatabase) {
      throw new Error(
        `refusing to reset unexpected database: ${current.rows[0]?.current_database ?? 'unknown'}`,
      );
    }
    const tables = await client.query<{ names: string | null }>(`
      SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename) AS names
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename NOT IN ('schema_migrations', 'IdentityNamespace')
    `);
    await client.query('BEGIN');
    try {
      if (tables.rows[0]?.names) {
        await client.query(
          `TRUNCATE TABLE ${tables.rows[0].names} RESTART IDENTITY CASCADE`,
        );
      }
      await client.query('DELETE FROM "IdentityNamespace" WHERE id <> 0');
      // Recreate the independent publisher allocator after truncation.
      await client.query(
        'INSERT INTO "IdentityNamespace" (id, domain, "signingKeyCreatedAt") VALUES (0, $1, 0) ' +
          'ON CONFLICT (id) DO UPDATE SET domain = EXCLUDED.domain',
        ['e2e-local.test'],
      );
      await client.query(
        'INSERT INTO "ProfileNamespaceFeedHead" (id, "endId") VALUES (0, 0)',
      );
      await client.query(RESTORE_SYSTEM_ACCOUNT_SQL);
      await client.query(
        'INSERT INTO "ProfileNamespaceChangeFeedHead" ("id", "endId") VALUES (0, 0) ON CONFLICT ("id") DO NOTHING',
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    await client.end();
  }
}

export async function dropDatabase(
  base: TestDatabaseOptions,
  database: string,
): Promise<void> {
  if (!/^[a-zA-Z0-9_]+$/.test(database)) {
    throw new Error(`unsafe test database name: ${database}`);
  }
  const client = new Client(testDatabaseOptions(base, 'postgres'));
  await client.connect();
  try {
    await client.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [database],
    );
    await client.query(`DROP DATABASE IF EXISTS "${database}"`);
  } finally {
    await client.end();
  }
}

export async function recreateDatabaseFromTemplate(
  base: TestDatabaseOptions,
  database: string,
  template: string,
): Promise<TestDatabaseOptions> {
  for (const name of [database, template]) {
    if (!/^[a-zA-Z0-9_]+$/.test(name)) {
      throw new Error(`unsafe test database name: ${name}`);
    }
  }
  const client = new Client(testDatabaseOptions(base, 'postgres'));
  await client.connect();
  try {
    // TimescaleDB starts a per-database background worker after migrations. It can reconnect to the
    // template between pg_terminate_backend() and CREATE DATABASE ... TEMPLATE, producing 55006 even
    // though no test process is using the database. Close the connection gate for the whole clone.
    await client.query(
      `ALTER DATABASE "${template}" WITH ALLOW_CONNECTIONS false`,
    );
    try {
      await client.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ANY($1::text[]) AND pid <> pg_backend_pid()',
        [[database, template]],
      );
      await client.query(`DROP DATABASE IF EXISTS "${database}"`);
      await client.query(
        `CREATE DATABASE "${database}" TEMPLATE "${template}"`,
      );
    } finally {
      await client.query(
        `ALTER DATABASE "${template}" WITH ALLOW_CONNECTIONS true`,
      );
    }
  } finally {
    await client.end();
  }
  return testDatabaseOptions(base, database);
}

export async function resetAndMigrateDatabase(
  options: TestDatabaseOptions,
  root: string,
): Promise<void> {
  const client = new Client(options);
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
  execFileSync(
    process.execPath,
    [
      join(E2E_PROGRAM_ROOT, 'node_modules/tsx/dist/cli.mjs'),
      join(E2E_PROGRAM_ROOT, 'scripts/migrate-db.ts'),
      'migrate',
    ],
    {
      cwd: root,
      env: {},
      stdio: 'inherit',
    },
  );
}
