import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestDatabaseOptions } from './e2e-database-config.js';
import {
  parseStartupConfig,
  type StartupConfig,
} from '../../src/common/startup-config.js';

export type TestStartupOverrides = {
  [K in keyof StartupConfig]?: StartupConfig[K] extends object
    ? Partial<StartupConfig[K]>
    : StartupConfig[K];
};

/** Every test node is an ordinary SOMS working directory, never an env-configured instance. */
export function prepareTestInstance(
  root: string,
  database: TestDatabaseOptions,
  overrides: TestStartupOverrides = {},
): void {
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  writeFileSync(join(data, 'database_password'), `${database.password}\n`, {
    mode: 0o600,
  });
  // Carry explicit PostgreSQL TLS trust into the isolated instance, if configured.
  const ca = typeof database.ssl === 'object' ? database.ssl.ca : undefined;
  const caFile = ca ? join(data, 'database-ca.pem') : null;
  if (caFile)
    writeFileSync(caFile, Array.isArray(ca) ? ca.join('\n') : ca!, {
      mode: 0o600,
    });
  const config = parseStartupConfig({
    ...overrides,
    mode: 'test',
    database: {
      ...overrides.database,
      host: database.host,
      port: database.port,
      name: database.database,
      user: database.user,
      tls: Boolean(database.ssl),
      caFile,
      poolMax: database.max ?? 10,
    },
    listener: {
      port: 3000,
      socketPath: null,
      tlsCert: null,
      tlsKey: null,
      trustedProxyCidrs: [],
      ...overrides.listener,
    },
    federation: { allowInsecureHttp: true, ...overrides.federation },
    logging: { query: false, ...overrides.logging },
    swaggerEnabled: true,
  });
  writeFileSync(
    join(data, 'startup.json'),
    `${JSON.stringify(config, null, 2)}\n`,
    { mode: 0o600 },
  );
}
