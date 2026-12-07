import { defineConfig } from 'drizzle-kit';
import { readDatabaseOptions } from './src/common/runtime-secret.js';
import { readStartupConfig } from './src/common/startup-config.js';
import { programDirectory } from './src/common/program-directory.js';

const { database } = readStartupConfig();
// Drizzle strips unrecognized object fields, so encode explicit pg operational defaults
// in its supported URL form instead of allowing PG* variables to fill them in.
const options = readDatabaseOptions();
const host = options.host.includes(':') ? `[${options.host}]` : options.host;
const url = new URL(`postgresql://${host}:${options.port}`);
url.username = encodeURIComponent(options.user);
url.password = encodeURIComponent(options.password);
url.pathname = `/${encodeURIComponent(options.database)}`;
url.searchParams.set('sslmode', database.tls ? 'verify-full' : 'disable');
if (database.caFile) url.searchParams.set('sslrootcert', database.caFile);
url.searchParams.set('sslnegotiation', 'postgres');
url.searchParams.set('application_name', 'soms');
url.searchParams.set('client_encoding', 'UTF8');
url.searchParams.set('replication', 'false');
url.searchParams.set('connectionTimeoutMillis', '0');
url.searchParams.set('options', '-c timezone=UTC');

export default defineConfig({
  dialect: 'postgresql',
  schema: programDirectory('src', 'database', 'schema.ts'),
  out: programDirectory('src', 'database'),
  dbCredentials: { url: url.toString() },
  strict: true,
  verbose: true,
});
