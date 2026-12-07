import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { readDatabaseOptions, readDataFile } from './runtime-secret.js';

let root: string;
let data: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'runtime-secret-'));
  data = join(root, 'data');
  mkdirSync(data);
  vi.spyOn(process, 'cwd').mockReturnValue(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('file-only database configuration', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgresql://env:env@environment.invalid/env');
    vi.stubEnv('PGHOST', 'environment.invalid');
    vi.stubEnv('PGUSER', 'environment-user');
    vi.stubEnv('PGPASSWORD', 'environment-password');
    vi.stubEnv('PGDATABASE', 'environment-database');
    vi.stubEnv('PGPORT', '9999');
    vi.stubEnv('PGPASSFILE', '/nonexistent-test-pgpass');
    vi.stubEnv('PGSSLMODE', 'no-verify');
    vi.stubEnv('PGSSLNEGOTIATION', 'direct');
    vi.stubEnv('PGAPPNAME', 'environment-name');
    vi.stubEnv('PGCLIENT_ENCODING', 'LATIN1');
    vi.stubEnv('PGOPTIONS', '-c timezone=Asia/Shanghai');
    vi.stubEnv('PGREPLICATION', 'database');
    vi.stubEnv('PGBINARY', 'true');
    vi.stubEnv('PGCONNECT_TIMEOUT', '99');
  });

  it.each(['missing', 'empty'])(
    'rejects a %s password file despite environment credentials',
    (kind) => {
      if (kind === 'empty')
        writeFileSync(join(data, 'database_password'), '\n');
      expect(() => readDatabaseOptions()).toThrow(
        'database_password is missing or empty',
      );
    },
  );

  it('does not fall back to obsolete secret files', () => {
    writeFileSync(
      join(data, 'database_url'),
      'postgresql://old:old@obsolete.invalid/db',
    );
    writeFileSync(join(data, 'postgres_password'), 'obsolete-password');
    expect(() => readDatabaseOptions()).toThrow(
      'database_password is missing or empty',
    );
  });

  it('rejects null characters without exposing the password', () => {
    writeFileSync(join(data, 'database_password'), 'private\0password');
    expect(() => readDatabaseOptions()).toThrow(
      'database_password must not contain null characters',
    );
  });

  it('provides complete driver options independent of PostgreSQL environment variables', () => {
    writeFileSync(join(data, 'database_password'), 'p@ss:/?#');
    writeFileSync(
      join(data, 'startup.json'),
      JSON.stringify({
        database: {
          host: 'file.invalid',
          user: 'file-user',
          name: 'file-db',
        },
      }),
    );
    const options = readDatabaseOptions();
    const client = new Client(options);
    // Constructing a client parses its options but does not connect to a database.
    expect(client.host).toBe('file.invalid');
    expect(client.user).toBe('file-user');
    expect(client.password).toBe('p@ss:/?#');
    expect(client.database).toBe('file-db');
    expect(client.port).toBe(5432);
    expect(client.ssl).toBe(false);
    expect(client).toMatchObject({
      binary: false,
      sslNegotiation: 'postgres',
      replication: 'false',
    });
    expect(
      (client as unknown as { connectionParameters: unknown })
        .connectionParameters,
    ).toMatchObject({
      options: '-c timezone=UTC',
      application_name: 'soms',
      client_encoding: 'UTF8',
      connect_timeout: 0,
    });
    expect(process.env.PGPASSWORD).toBe('environment-password');
  });

  it('uses standalone connection defaults when startup settings are omitted', () => {
    writeFileSync(join(data, 'database_password'), 'test-password');
    expect(readDatabaseOptions()).toMatchObject({
      host: '127.0.0.1',
      port: 5432,
      database: 'soms',
      user: 'soms',
      password: 'test-password',
    });
  });

  it('uses verified TLS and a CA file from startup configuration without inheriting SSL environment settings', () => {
    writeFileSync(join(data, 'database_password'), 'test-password');
    const caFile = join(data, 'test-ca.pem');
    writeFileSync(caFile, 'test CA content');
    writeFileSync(
      join(data, 'startup.json'),
      JSON.stringify({
        database: { port: 6543, tls: true, caFile, poolMax: 7 },
      }),
    );
    const options = readDatabaseOptions();
    expect(options.max).toBe(7);
    const client = new Client(options);
    expect(client.port).toBe(6543);
    expect(client.ssl).toEqual({
      rejectUnauthorized: true,
      ca: 'test CA content',
    });
  });
});

describe('runtime secret resolution', () => {
  it('reads only the working directory data files without changing environment credentials', () => {
    vi.stubEnv('SOMS_DATA_DIR', '/nonexistent-environment-data');
    vi.stubEnv('PGPASSWORD', 'environment-password');
    writeFileSync(join(data, 'database_password'), '  test-password\n');
    expect(readDataFile('database_password')).toBe('test-password');
    expect(process.env.PGPASSWORD).toBe('environment-password');
  });

  it('returns undefined only for missing or empty secrets', () => {
    expect(readDataFile('database_password')).toBeUndefined();
    writeFileSync(join(data, 'database_password'), '\n');
    expect(readDataFile('database_password')).toBeUndefined();
  });

  it('does not silently fall back when the secret cannot be read', () => {
    mkdirSync(join(data, 'database_password'));
    expect(() => readDatabaseOptions()).toThrow();
  });
});
