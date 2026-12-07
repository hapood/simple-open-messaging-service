import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from './database.service.js';

describe('DatabaseService.connectWithRetry', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'database-service-'));
    mkdirSync(join(root, 'data'));
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    writeFileSync(
      join(root, 'data', 'database_password'),
      'temporary-test-password',
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  const newService = () =>
    new DatabaseService() as unknown as {
      pool: {
        options: { options?: string };
        connect: () => Promise<{
          query: (
            sql: string,
          ) => Promise<{ rows: Array<{ timezone: string }> }>;
          release(): void;
        }>;
      };
      connectWithRetry(opts: {
        maxAttempts: number;
        baseDelayMs: number;
        maxDelayMs: number;
      }): Promise<void>;
    };

  const client = {
    query: vi.fn().mockResolvedValue({ rows: [{ timezone: 'UTC' }] }),
    release: vi.fn(),
  };

  it('pins every pool connection to UTC', () => {
    expect(newService().pool.options.options).toBe('-c timezone=UTC');
  });

  it('resolves after transient connection failures', async () => {
    const service = newService();
    const connect = vi
      .spyOn(service.pool, 'connect')
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(client);

    await expect(
      service.connectWithRetry({
        maxAttempts: 5,
        baseDelayMs: 1,
        maxDelayMs: 2,
      }),
    ).resolves.toBeUndefined();
    expect(connect).toHaveBeenCalledTimes(3);
    expect(client.query).toHaveBeenCalledWith(
      "SELECT current_setting('TimeZone') AS timezone",
    );
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('rejects a connection whose effective timezone is not UTC', async () => {
    const service = newService();
    const nonUtcClient = {
      query: vi.fn().mockResolvedValue({
        rows: [{ timezone: 'Asia/Shanghai' }],
      }),
      release: vi.fn(),
    };
    vi.spyOn(service.pool, 'connect').mockResolvedValue(nonUtcClient);

    await expect(
      service.connectWithRetry({
        maxAttempts: 1,
        baseDelayMs: 1,
        maxDelayMs: 2,
      }),
    ).rejects.toThrow(
      'database session timezone must be UTC (got Asia/Shanghai)',
    );
    expect(nonUtcClient.release).toHaveBeenCalledOnce();
  });

  it('resolves on the first successful connection', async () => {
    const service = newService();
    const connect = vi.spyOn(service.pool, 'connect').mockResolvedValue(client);

    await expect(
      service.connectWithRetry({
        maxAttempts: 5,
        baseDelayMs: 1,
        maxDelayMs: 2,
      }),
    ).resolves.toBeUndefined();
    expect(connect).toHaveBeenCalledOnce();
  });

  it('rethrows the underlying error after exhausting retries', async () => {
    const service = newService();
    const connect = vi
      .spyOn(service.pool, 'connect')
      .mockRejectedValue(new Error('down'));

    await expect(
      service.connectWithRetry({
        maxAttempts: 3,
        baseDelayMs: 1,
        maxDelayMs: 2,
      }),
    ).rejects.toThrow('down');
    expect(connect).toHaveBeenCalledTimes(3);
  });

  it('does not retry when maxAttempts is one', async () => {
    const service = newService();
    const connect = vi
      .spyOn(service.pool, 'connect')
      .mockRejectedValue(new Error('down'));

    await expect(
      service.connectWithRetry({
        maxAttempts: 1,
        baseDelayMs: 1,
        maxDelayMs: 2,
      }),
    ).rejects.toThrow('down');
    expect(connect).toHaveBeenCalledOnce();
  });

  it('rejects missing file credentials even when PostgreSQL environment variables are set', () => {
    rmSync(join(root, 'data', 'database_password'));
    vi.stubEnv('DATABASE_URL', 'postgresql://env:env@localhost/env');
    vi.stubEnv('PGHOST', 'postgres');
    vi.stubEnv('PGDATABASE', 'soms');
    vi.stubEnv('PGUSER', 'timescale');
    vi.stubEnv('PGPASSWORD', 'environment-password');
    expect(() => new DatabaseService()).toThrow(
      'database_password is missing or empty',
    );
  });

  it('reads retry policy from startup configuration rather than the environment', async () => {
    writeFileSync(
      join(root, 'data', 'startup.json'),
      JSON.stringify({
        database: {
          connectRetries: 2,
          connectBaseDelayMs: 4,
          connectMaxDelayMs: 8,
        },
      }),
    );
    vi.stubEnv('DATABASE_CONNECT_RETRIES', '99');
    const service = new DatabaseService();
    const retry = vi
      .spyOn(
        service as unknown as {
          connectWithRetry: (options: unknown) => Promise<void>;
        },
        'connectWithRetry',
      )
      .mockResolvedValue();
    await service.onModuleInit();
    expect(retry).toHaveBeenCalledWith({
      maxAttempts: 2,
      baseDelayMs: 4,
      maxDelayMs: 8,
    });
  });

  it('reads pool size from startup configuration rather than the environment', () => {
    vi.stubEnv('DATABASE_POOL_MAX', '99');
    writeFileSync(
      join(root, 'data', 'startup.json'),
      JSON.stringify({ database: { poolMax: 7 } }),
    );
    expect(new DatabaseService().pool.options.max).toBe(7);
  });
});
