import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import type { TestDatabaseOptions } from './e2e-database-config.js';
import { fixtureDatabaseOptions } from './e2e-database-fixture.js';

const mocks = vi.hoisted(() => ({
  ensure: vi.fn(async (base: TestDatabaseOptions, database: string) => ({
    ...base,
    database,
  })),
  clone: vi.fn(
    async (
      _options: TestDatabaseOptions,
      _database: string,
      _template: string,
    ) => undefined,
  ),
  migrate: vi.fn(
    async (_options: TestDatabaseOptions, _root: string) => undefined,
  ),
  drop: vi.fn(
    async (_options: TestDatabaseOptions, _database: string) => undefined,
  ),
  compile: vi.fn(),
}));
vi.mock('../../src/common/runtime-secret.js', () => ({
  readDatabaseOptions: () => ({ ...fixtureDatabaseOptions }),
}));
vi.mock('../database.js', () => ({
  ensureDatabase: mocks.ensure,
  recreateDatabaseFromTemplate: mocks.clone,
  resetAndMigrateDatabase: mocks.migrate,
  dropDatabase: mocks.drop,
}));
vi.mock('../federation-harness.js', () => ({
  ensureCompiledEntry: mocks.compile,
}));
import globalSetup from '../global-setup.js';
import { E2E_MAX_WORKERS } from '../e2e-config.js';

afterEach(() => vi.clearAllMocks());

describe('E2E run preparation without PostgreSQL', () => {
  it('provides only run metadata, prepares separate worker files and tears down all databases', async () => {
    const provide = vi.fn();
    const teardown = await globalSetup({ provide } as unknown as TestProject);
    const [key, { id, root }] = provide.mock.calls[0];
    try {
      expect(key).toBe('e2eRun');
      expect(Object.keys(provide.mock.calls[0][1]).sort()).toEqual([
        'id',
        'root',
      ]);
      expect(mocks.clone).toHaveBeenCalledTimes(E2E_MAX_WORKERS * 4);
      const names = mocks.clone.mock.calls.map((args: unknown[]) => args[1]);
      expect(new Set(names).size).toBe(E2E_MAX_WORKERS * 4);
      for (let worker = 1; worker <= E2E_MAX_WORKERS; worker++) {
        const data = join(root, `worker-${worker}/data`);
        const config = JSON.parse(
          readFileSync(join(data, 'startup.json'), 'utf8'),
        );
        expect(config.database.name).toBe(`soms_test_${id}_fork${worker}`);
        expect(readFileSync(join(data, 'database_password'), 'utf8')).toBe(
          `${fixtureDatabaseOptions.password}\n`,
        );
        expect(existsSync(join(data, 'database_url'))).toBe(false);
      }
      expect(mocks.migrate).toHaveBeenCalledWith(
        expect.objectContaining({
          database: expect.stringContaining(`soms_test_${id}`),
        }),
        join(root, 'migration'),
      );
    } finally {
      await teardown();
    }
    expect(mocks.drop).toHaveBeenCalledTimes(1 + E2E_MAX_WORKERS * 4);
    expect(existsSync(root)).toBe(false);
  });

  it('cleans up allocated databases and private files when migration fails', async () => {
    mocks.migrate.mockRejectedValueOnce(new Error('fixture migration failure'));
    await expect(
      globalSetup({ provide: vi.fn() } as unknown as TestProject),
    ).rejects.toThrow('fixture migration failure');
    const root = mocks.migrate.mock.calls[0]?.[1];
    expect(root).toBeDefined();
    expect(existsSync(root!)).toBe(false);
    expect(mocks.drop).toHaveBeenCalledTimes(1);
  });
});
