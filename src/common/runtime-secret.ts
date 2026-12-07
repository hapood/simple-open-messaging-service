import { readFileSync } from 'node:fs';
import { dataDirectory } from './data-directory.js';
import { readStartupConfig } from './startup-config.js';
import type { PoolConfig } from 'pg';

/** Complete driver options. No connection identity or operational setting comes from PG*. */
export function readDatabaseOptions(): PoolConfig & {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  // Supported by pg even though its external type declarations omit these fields.
  sslnegotiation: 'postgres';
  replication: 'false';
  binary: false;
} {
  const { database } = readStartupConfig();
  const password = readDataFile('database_password');
  if (!password) {
    throw new Error(
      'database_password is missing or empty in the data directory',
    );
  }
  if (password.includes('\0')) {
    throw new Error('database_password must not contain null characters');
  }
  return {
    host: database.host,
    port: database.port,
    user: database.user,
    password,
    database: database.name,
    ssl: database.tls
      ? {
          rejectUnauthorized: true,
          ...(database.caFile
            ? { ca: readFileSync(database.caFile, 'utf8') }
            : {}),
        }
      : false,
    sslnegotiation: 'postgres',
    application_name: 'soms',
    client_encoding: 'UTF8',
    replication: 'false',
    binary: false,
    connectionTimeoutMillis: 0,
    max: database.poolMax,
    // Pin UTC explicitly rather than inheriting PGOPTIONS or server defaults.
    options: '-c timezone=UTC',
  };
}

/** Read a persisted startup secret. Never copies the value into process.env. */
export function readDataFile(name: string): string | undefined {
  try {
    const value = readFileSync(dataDirectory(name), 'utf8').trim();
    return value || undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
