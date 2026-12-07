import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const repository = fileURLToPath(new URL('../', import.meta.url));
const tsx = createRequire(import.meta.url).resolve('tsx');
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const commands = [
  ['migration', ['scripts/migrate-db.ts', 'status']],
  ['readiness gate', ['scripts/migrate-db.ts', 'wait']],
  ['admin password reset', ['scripts/reset-admin-password.ts']],
  ['Drizzle configuration', ['drizzle.config.ts']],
];

test('Drizzle driver options ignore inherited PostgreSQL operational settings', () => {
  const root = mkdtempSync(join(tmpdir(), 'drizzle-secrets-'));
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'database_password'), 'file:p@ss/%?#');
    writeFileSync(join(root, 'data', 'startup.json'), JSON.stringify({ database: {
      host: 'file.invalid', user: 'file-user', name: 'db',
    } }));
    const source = `
      import assert from 'node:assert/strict';
      import config from ${JSON.stringify(new URL('../drizzle.config.ts', import.meta.url).href)};
      import pg from ${JSON.stringify(new URL('../node_modules/pg/esm/index.mjs', import.meta.url).href)};
      const client = new pg.Client({ connectionString: config.dbCredentials.url });
      assert.equal(client.ssl, false);
      assert.equal(client.sslNegotiation, 'postgres');
      assert.equal(client.user, 'file-user');
      assert.equal(client.password, 'file:p@ss/%?#');
      assert.equal(client.port, 5432);
      assert.equal(client.connectionParameters.connect_timeout, 0);
      assert.equal(client.connectionParameters.options, '-c timezone=UTC');
      assert.equal(client.connectionParameters.application_name, 'soms');
      assert.equal(client.connectionParameters.client_encoding, 'UTF8');
      assert.equal(client.replication, 'false');
    `;
    const result = spawnSync(
      process.execPath,
      ['--import', tsx, '--input-type=module', '--eval', source],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          PGSSLMODE: 'no-verify',
          PGSSLNEGOTIATION: 'direct',
          PGOPTIONS: '-c timezone=Asia/Shanghai',
          PGCONNECT_TIMEOUT: '99',
          PGAPPNAME: 'environment-name',
          PGCLIENT_ENCODING: 'LATIN1',
          PGREPLICATION: 'database',
        },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [name, args] of commands) {
  for (const file of ['missing', 'empty']) {
    test(`${name} rejects ${file} file credentials despite environment credentials`, () => {
      const root = mkdtempSync(join(tmpdir(), 'script-secrets-'));
      try {
        mkdirSync(join(root, 'data'));
        if (file === 'empty') {
          writeFileSync(join(root, 'data', 'database_password'), '\n');
        }
        const result = spawnSync(
          process.execPath,
          ['--import', tsx, join(repository, args[0]), ...args.slice(1)],
          {
            cwd: root,
            encoding: 'utf8',
            input: 'temporary-test-password\n',
            timeout: 15000,
            env: {
              PATH: process.env.PATH,
              HOME: root,
              DATABASE_URL: 'postgresql://env:env@127.0.0.1:1/env',
              PGHOST: '127.0.0.1',
              PGPORT: '1',
              PGUSER: 'environment-user',
              PGPASSWORD: 'environment-password',
              PGDATABASE: 'environment-database',
            },
          },
        );
        assert.ifError(result.error);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /database_password is missing or empty/);
        assert.doesNotMatch(result.stderr, /ECONNREFUSED|environment-password/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}
