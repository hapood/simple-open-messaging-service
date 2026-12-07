import type { TestDatabaseOptions } from './e2e-database-config.js';

/** Synthetic credentials for filesystem/mocked harness tests; never connect with these. */
export const fixtureDatabaseOptions: TestDatabaseOptions = {
  host: 'localhost',
  port: 5432,
  user: 'fixture',
  password: 'fixture-password',
  database: 'isolated',
  ssl: false,
  sslnegotiation: 'postgres',
  replication: 'false',
  binary: false,
};
