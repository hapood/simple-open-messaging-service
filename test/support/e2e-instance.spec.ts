import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { prepareTestInstance } from './e2e-instance.js';
import { fixtureDatabaseOptions } from './e2e-database-fixture.js';
import { existsSync } from 'node:fs';
import {
  e2eTemplateDatabaseName,
  e2eWorkerDatabaseName,
} from '../e2e-database-names.js';
import { E2E_PROGRAM_ROOT, FEDERATION_APP_MAIN } from './program-paths.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function instance() {
  const root = mkdtempSync(join(tmpdir(), 'soms-e2e-fixture-'));
  roots.push(root);
  return root;
}

describe('file-backed E2E instances', () => {
  it('writes private credentials and nested startup settings into each node cwd/data', () => {
    const root = instance();
    prepareTestInstance(root, fixtureDatabaseOptions, {
      listener: { port: 8123 },
      federation: {
        signingKeyLifetimeMs: 120000,
        successorPrepublicationMs: 20000,
        predecessorRetentionMs: 20000,
        clockSkewBudgetMs: 2000,
      },
    });
    const config = JSON.parse(
      readFileSync(join(root, 'data/startup.json'), 'utf8'),
    );
    expect(config).toMatchObject({
      mode: 'test',
      listener: {
        port: 8123,
        socketPath: null,
        tlsCert: null,
        tlsKey: null,
        trustedProxyCidrs: [],
      },
      federation: { allowInsecureHttp: true, signingKeyLifetimeMs: 120000 },
      logging: { query: false },
      swaggerEnabled: true,
    });
    expect(config.database).toMatchObject({
      host: 'localhost',
      port: 5432,
      name: 'isolated',
      user: 'fixture',
    });
    expect(JSON.stringify(config)).not.toContain(
      fixtureDatabaseOptions.password,
    );
    expect(existsSync(join(root, 'data/database_url'))).toBe(false);
    expect(readFileSync(join(root, 'data/database_password'), 'utf8')).toBe(
      `${fixtureDatabaseOptions.password}\n`,
    );
    expect(statSync(join(root, 'data/database_password')).mode & 0o777).toBe(
      0o600,
    );
    expect(statSync(join(root, 'data')).mode & 0o777).toBe(0o700);
  });

  it('isolates runs, workers and nodes without environment-derived identifiers', () => {
    expect(e2eTemplateDatabaseName('abc123')).toBe('soms_test_abc123');
    const names = new Set(
      ['abc123', 'def456'].flatMap((run) =>
        ['1', '2'].flatMap((worker) =>
          [undefined, 'a', 'b', 'c'].map((node) =>
            e2eWorkerDatabaseName(
              run,
              worker,
              node as 'a' | 'b' | 'c' | undefined,
            ),
          ),
        ),
      ),
    );
    expect(names.size).toBe(16);
    expect(() => e2eTemplateDatabaseName('../escape')).toThrow();
    expect(() => e2eWorkerDatabaseName('abc123', '../escape')).toThrow();
  });

  it('resolves installed build resources independently of the instance root', () => {
    expect(isAbsolute(E2E_PROGRAM_ROOT)).toBe(true);
    expect(FEDERATION_APP_MAIN).toBe(
      join(E2E_PROGRAM_ROOT, '.e2e-build/test/federation-app.main.js'),
    );
    expect(
      readFileSync(join(E2E_PROGRAM_ROOT, 'package.json'), 'utf8'),
    ).toContain('simple-open-messaging-service');
  });
});
