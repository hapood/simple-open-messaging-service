import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptedSecret, systemSetting } from '../database/schema.js';
import type { DatabaseService } from '../database/database.service.js';
import type { CaddyAdminClient } from './caddy-admin.client.js';
import { EdgeService } from './edge.service.js';
import { createDefaultEdgeConfig } from './edge-config.types.js';
import {
  EDGE_CONFIG_SETTING_KEY,
  EDGE_LAST_KNOWN_GOOD_SETTING_KEY,
  EDGE_PENDING_APPLY_SETTING_KEY,
  saveEdgeDnsCredentials,
  loadEdgeDnsCredentials,
} from './edge-config.store.js';

vi.mock('./edge-fatal.js', () => ({
  fatalEdgeFailure: vi.fn(() => {
    throw new Error('supervised restart');
  }),
}));

function createFakeDb() {
  const settings = new Map<string, string>();
  const secrets = new Map<string, string>();

  const extractKey = (where: unknown): string | undefined => {
    const chunks = (where as { queryChunks?: unknown[] })?.queryChunks ?? [];
    for (const chunk of chunks) {
      const value = (chunk as { value?: unknown })?.value;
      if (typeof value === 'string') return value;
    }
    return undefined;
  };

  const db = {
    query: {
      systemSetting: {
        findFirst: async ({ where }: { where: unknown }) => {
          const key = extractKey(where);
          if (!key || !settings.has(key)) return undefined;
          return { value: settings.get(key)! };
        },
      },
      encryptedSecret: {
        findFirst: async ({ where }: { where: unknown }) => {
          const key = extractKey(where);
          if (!key || !secrets.has(key)) return undefined;
          return { envelope: secrets.get(key)! };
        },
      },
    },
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          if (table === systemSetting) {
            settings.set(values.key as string, values.value as string);
          } else if (table === encryptedSecret) {
            secrets.set(values.key as string, values.envelope as string);
          }
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: async (where: unknown) => {
        const key = extractKey(where);
        if (!key) return;
        if (table === systemSetting) settings.delete(key);
        if (table === encryptedSecret) secrets.delete(key);
      },
    }),
  };

  const database = {
    db: {
      ...db,
      transaction: async <T>(
        run: (tx: typeof db) => Promise<T>,
      ): Promise<T> => {
        const savedSettings = new Map(settings);
        const savedSecrets = new Map(secrets);
        try {
          return await run(db);
        } catch (error) {
          settings.clear();
          secrets.clear();
          savedSettings.forEach((value, key) => settings.set(key, value));
          savedSecrets.forEach((value, key) => secrets.set(key, value));
          throw error;
        }
      },
    },
  };
  return { database: database as never, settings, secrets };
}

describe('EdgeService', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'soms-edge-svc-'));
    mkdirSync(join(dataDir, 'data'));
    vi.spyOn(process, 'cwd').mockReturnValue(dataDir);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  });

  function createCaddyMock() {
    return {
      getSocketPath: () => '/tmp/soms/caddy-admin.sock',
      isReachable: vi.fn(async () => true),
      adaptCaddyfile: vi.fn(async () => ({ ok: true as const })),
      loadCaddyfile: vi.fn<CaddyAdminClient['loadCaddyfile']>(
        async () => undefined,
      ),
    };
  }

  it('applies, validates via /adapt, loads, and confirms a new edge configuration', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    const identity = {
      lockExpectedDomainInTx: vi.fn(async () => undefined),
      getStagedDomain: vi.fn(async () => null),
      getDomain: vi.fn(async () => 'chat.example.com'),
      discardCapturedDraft: vi.fn(async () => undefined),
    };
    const svc = new EdgeService(
      fake.database,
      identity as never,
      caddy as unknown as CaddyAdminClient,
    );

    const pending = await svc.apply({
      config: {
        mode: 'single-port',
        webDomain: 'chat.example.com',
        lanDomain: null,
        httpsPort: 7667,
        tls: {
          mode: 'acme-dns',
          acmeEmail: 'ops@example.com',
          dnsProvider: 'cloudflare',
        },
        clientCerts: false,
        adminLanOnly: false,
        bootstrapPort: 7667,
        bootstrapAccess: 'all',
      },
      dnsCredentials: {
        provider: 'cloudflare',
        values: { apiToken: 'cf-secret-token' },
      },
    });

    expect(caddy.adaptCaddyfile).toHaveBeenCalledTimes(1);
    expect(caddy.loadCaddyfile).toHaveBeenCalledTimes(1);
    expect(caddy.loadCaddyfile.mock.calls[0]?.[0]).toContain(
      'dns cloudflare "cf-secret-token"',
    );
    expect(caddy.loadCaddyfile.mock.calls[0]?.[0]).toContain(
      'persist_config off',
    );

    expect(pending.createdAt).toBe(now);
    expect(pending.deadlineAt).toBe(now + 120_000);
    expect(pending.config.updatedAt).toBe(now);
    expect(pending.previousConfig.updatedAt).toBe(now);
    expect((await svc.getStatus()).pendingApply).toMatchObject({
      createdAt: now,
      deadlineAt: now + 120_000,
      config: { updatedAt: now },
      previousConfig: { updatedAt: now },
    });

    await expect(svc.confirm(pending.applyId, 'wrong-token')).rejects.toThrow(
      /No matching pending edge configuration apply/,
    );
    const confirmed = await svc.confirm(pending.applyId, pending.confirmToken);
    expect(confirmed.config.mode).toBe('single-port');

    const status = await svc.getStatus();
    expect(confirmed.config.updatedAt).toBe(now);
    expect(status.config.updatedAt).toBe(now);
    expect(status.lastKnownGood?.updatedAt).toBe(now);
    expect(status.config.mode).toBe('single-port');
    expect(status.pendingApply).toBeNull();
    expect(status.dnsCredentials).toEqual({
      configured: true,
      provider: 'cloudflare',
      fields: ['apiToken'],
    });
    svc.onModuleDestroy();
  });

  it.each([
    [{ port: 4321 }, '127.0.0.1:4321'],
    [
      { socketPath: '/tmp/instance-backend.sock' },
      'unix//tmp/instance-backend.sock',
    ],
    [
      { port: 4322, tlsCert: 'cert.pem', tlsKey: 'key.pem' },
      'https://127.0.0.1:4322',
    ],
  ] as const)(
    'resolves the startup listener for apply and initial push (%j)',
    async (listener, upstream) => {
      writeFileSync(
        join(dataDir, 'data/startup.json'),
        JSON.stringify({ listener }),
      );
      const fake = createFakeDb();
      const caddy = createCaddyMock();
      const svc = new EdgeService(
        fake.database,
        {
          lockExpectedDomainInTx: vi.fn(async () => undefined),
          getStagedDomain: vi.fn(async () => null),
          getDomain: vi.fn(async () => null),
        } as never,
        caddy as unknown as CaddyAdminClient,
      );
      try {
        await svc.onModuleInit();
        await svc.apply({ config: createDefaultEdgeConfig() });
        expect(caddy.loadCaddyfile).toHaveBeenCalledTimes(2);
        for (const [output] of caddy.loadCaddyfile.mock.calls as unknown as [
          string,
        ][]) {
          expect(output).toContain(`reverse_proxy ${upstream}`);
        }
      } finally {
        svc.onModuleDestroy();
      }
    },
  );

  it.each([
    undefined,
    null,
    { provider: 'cloudflare' as const, values: { apiToken: ' ' } },
  ])(
    'retains saved DNS credentials when the update is absent or blank (%j)',
    async (dnsCredentials) => {
      const fake = createFakeDb();
      await saveEdgeDnsCredentials(
        (fake.database as DatabaseService).db,
        'cloudflare',
        { apiToken: 'saved-token' },
      );
      const caddy = createCaddyMock();
      const svc = new EdgeService(
        fake.database,
        {
          lockExpectedDomainInTx: vi.fn(async () => undefined),
          getStagedDomain: vi.fn(async () => null),
          getDomain: vi.fn(async () => 'chat.example.com'),
        } as never,
        caddy as unknown as CaddyAdminClient,
      );
      try {
        await svc.apply({
          config: {
            ...createDefaultEdgeConfig(),
            mode: 'single-port',
            tls: {
              mode: 'acme-dns',
              acmeEmail: null,
              dnsProvider: 'cloudflare',
            },
          },
          dnsCredentials,
        });
        expect(caddy.loadCaddyfile.mock.calls[0]?.[0]).toContain(
          'dns cloudflare "saved-token"',
        );
      } finally {
        svc.onModuleDestroy();
      }
    },
  );

  it('resolves legacy timestamps and omitted TLS options in every status configuration', async () => {
    const fake = createFakeDb();
    const now = Date.now();
    const legacy = {
      ...createDefaultEdgeConfig(),
      updatedAt: new Date(now).toISOString(),
      tls: { mode: 'internal' },
    };
    fake.settings.set(EDGE_CONFIG_SETTING_KEY, JSON.stringify(legacy));
    fake.settings.set(EDGE_LAST_KNOWN_GOOD_SETTING_KEY, JSON.stringify(legacy));
    fake.settings.set(
      EDGE_PENDING_APPLY_SETTING_KEY,
      JSON.stringify({
        applyId: 'legacy',
        createdAt: new Date(now).toISOString(),
        deadlineAt: new Date(now + 120_000).toISOString(),
        config: legacy,
        previousConfig: legacy,
      }),
    );
    const svc = new EdgeService(
      fake.database,
      {} as never,
      createCaddyMock() as unknown as CaddyAdminClient,
    );
    const status = await svc.getStatus();
    expect(status.pendingApply?.createdAt).toBe(now);
    expect(status.pendingApply?.deadlineAt).toBe(now + 120_000);
    for (const config of [
      status.config,
      status.lastKnownGood,
      status.pendingApply?.config,
      status.pendingApply?.previousConfig,
    ]) {
      expect(config?.updatedAt).toBe(now);
      expect(config?.tls).toEqual({
        mode: 'internal',
        acmeEmail: null,
        dnsProvider: null,
      });
    }
  });

  it('auto-rolls back when confirm deadline expires', async () => {
    vi.useFakeTimers();
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    const identity = {
      lockExpectedDomainInTx: vi.fn(async () => undefined),
      getStagedDomain: vi.fn(async () => null),
      getDomain: vi.fn(async () => 'chat.example.com'),
      discardCapturedDraft: vi.fn(async () => undefined),
    };
    const svc = new EdgeService(
      fake.database,
      identity as never,
      caddy as unknown as CaddyAdminClient,
    );

    await svc.apply({
      config: {
        mode: 'standard',
        webDomain: 'chat.example.com',
        lanDomain: null,
        httpsPort: 443,
        tls: {
          mode: 'acme-http',
          acmeEmail: 'ops@example.com',
          dnsProvider: null,
        },
        clientCerts: false,
        adminLanOnly: false,
        bootstrapPort: 7667,
        bootstrapAccess: 'all',
      },
      confirmTimeoutMs: 5000,
    });

    expect(caddy.loadCaddyfile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);

    expect(caddy.loadCaddyfile).toHaveBeenCalledTimes(2);
    const status = await svc.getStatus();
    expect(status.config.mode).toBe('bootstrap');
    expect(status.pendingApply).toBeNull();
    svc.onModuleDestroy();
  });

  it.each([5000, 5001])(
    'rejects confirmation at elapsed %s ms even before the rollback callback runs',
    async (elapsed) => {
      vi.useFakeTimers();
      const startedAt = Date.now();
      const fake = createFakeDb();
      const caddy = createCaddyMock();
      const identity = {
        lockExpectedDomainInTx: vi.fn(async () => undefined),
        getStagedDomain: vi.fn(async () => null),
        getDomain: vi.fn(async () => 'chat.example.com'),
        discardCapturedDraft: vi.fn(async () => undefined),
      };
      const svc = new EdgeService(
        fake.database,
        identity as never,
        caddy as unknown as CaddyAdminClient,
      );
      try {
        const pending = await svc.apply({
          config: {
            mode: 'standard',
            webDomain: 'chat.example.com',
            lanDomain: null,
            httpsPort: 443,
            tls: { mode: 'internal', acmeEmail: null, dnsProvider: null },
            clientCerts: false,
            adminLanOnly: false,
            bootstrapPort: 7667,
            bootstrapAccess: 'all',
          },
          confirmTimeoutMs: 5000,
        });
        // Move wall time without running timers to reproduce a delayed callback.
        vi.setSystemTime(startedAt + elapsed);
        await expect(
          svc.confirm(pending.applyId, pending.confirmToken),
        ).rejects.toThrow('Edge configuration confirmation has expired');
        const status = await svc.getStatus();
        expect(status.config.mode).toBe('bootstrap');
        expect(status.pendingApply?.applyId).toBe(pending.applyId);
        expect(identity.discardCapturedDraft).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5000);
        expect((await svc.getStatus()).pendingApply).toBeNull();
        expect(caddy.loadCaddyfile).toHaveBeenCalledTimes(2);
      } finally {
        svc.onModuleDestroy();
      }
    },
  );

  it('keeps confirmed secrets and recovery journal when load and rollback both fail', async () => {
    const fake = createFakeDb();
    const db = (fake.database as DatabaseService).db;
    await saveEdgeDnsCredentials(db, 'cloudflare', {
      apiToken: 'confirmed-token',
    });
    const caddy = createCaddyMock();
    const identity = {
      lockExpectedDomainInTx: vi.fn(async () => undefined),
      getStagedDomain: vi.fn(async () => null),
      getDomain: () => 'chat.example.com',
      discardCapturedDraft: vi.fn(),
    };
    const svc = new EdgeService(
      fake.database,
      identity as never,
      caddy as never,
    );
    caddy.loadCaddyfile.mockImplementation(async () => {
      expect(fake.settings.has(EDGE_PENDING_APPLY_SETTING_KEY)).toBe(true);
      throw new Error('lost response');
    });
    try {
      await expect(
        svc.apply({
          config: createDefaultEdgeConfig(),
          dnsCredentials: {
            provider: 'cloudflare',
            values: { apiToken: 'candidate-token' },
          },
        }),
      ).rejects.toThrow('supervised restart');
      expect((await loadEdgeDnsCredentials(db))?.values.apiToken).toBe(
        'confirmed-token',
      );
      expect((await svc.getStatus()).pendingApply?.phase).toBe('loading');
      expect(identity.discardCapturedDraft).not.toHaveBeenCalled();
      expect(JSON.stringify([...fake.settings])).not.toContain(
        'candidate-token',
      );
      caddy.loadCaddyfile.mockResolvedValue(undefined);
      await svc.rollback();
      expect((await svc.getStatus()).pendingApply).toBeNull();
      expect(
        [...fake.secrets.keys()].some((key) =>
          key.startsWith('edge:pending-dns:'),
        ),
      ).toBe(false);
    } finally {
      svc.onModuleDestroy();
    }
  });

  it('rejects competing applies and promotes credentials only with confirmation', async () => {
    const fake = createFakeDb();
    const db = (fake.database as DatabaseService).db;
    await saveEdgeDnsCredentials(db, 'cloudflare', {
      apiToken: 'confirmed-token',
    });
    const svc = new EdgeService(
      fake.database,
      {
        lockExpectedDomainInTx: vi.fn(async () => undefined),
        getStagedDomain: vi.fn(async () => null),
        getDomain: () => null,
      } as never,
      createCaddyMock() as never,
    );
    try {
      const results = await Promise.allSettled([
        svc.apply({
          config: createDefaultEdgeConfig(),
          dnsCredentials: {
            provider: 'cloudflare',
            values: { apiToken: 'candidate-token' },
          },
        }),
        svc.apply({ config: createDefaultEdgeConfig() }),
      ]);
      expect(results[0].status).toBe('fulfilled');
      expect(results[1].status).toBe('rejected');
      expect((await loadEdgeDnsCredentials(db))?.values.apiToken).toBe(
        'confirmed-token',
      );
      if (results[0].status !== 'fulfilled') throw new Error('apply failed');
      await svc.confirm(
        results[0].value.applyId,
        results[0].value.confirmToken,
      );
      expect((await loadEdgeDnsCredentials(db))?.values.apiToken).toBe(
        'candidate-token',
      );
    } finally {
      svc.onModuleDestroy();
    }
  });

  it('fails startup with the journal intact and recovers on the next start without retry timers', async () => {
    vi.useFakeTimers();
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    const identity = {
      lockExpectedDomainInTx: vi.fn(async () => undefined),
      getStagedDomain: vi.fn(async () => null),
      getDomain: () => null,
      discardCapturedDraft: vi.fn(),
    };
    const original = new EdgeService(
      fake.database,
      identity as never,
      caddy as never,
    );
    await original.apply({ config: createDefaultEdgeConfig() });
    original.onModuleDestroy();
    caddy.isReachable.mockResolvedValue(false);
    const restarted = new EdgeService(
      fake.database,
      identity as never,
      caddy as never,
    );
    try {
      await expect(restarted.onModuleInit()).rejects.toThrow(
        'supervised restart',
      );
      expect((await restarted.getStatus()).pendingApply).not.toBeNull();
      expect(identity.discardCapturedDraft).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      caddy.isReachable.mockResolvedValue(true);
      const next = new EdgeService(
        fake.database,
        identity as never,
        caddy as never,
      );
      await next.onModuleInit();
      expect((await next.getStatus()).pendingApply).toBeNull();
    } finally {
      restarted.onModuleDestroy();
    }
  });

  it('retains candidate and confirmed credentials when confirmation persistence fails', async () => {
    const fake = createFakeDb();
    const db = (fake.database as DatabaseService).db;
    await saveEdgeDnsCredentials(db, 'cloudflare', { apiToken: 'old-token' });
    const svc = new EdgeService(
      fake.database,
      {
        lockExpectedDomainInTx: vi.fn(async () => undefined),
        getStagedDomain: vi.fn(async () => null),
        getDomain: () => null,
      } as never,
      createCaddyMock() as never,
    );
    try {
      const pending = await svc.apply({
        config: createDefaultEdgeConfig(),
        dnsCredentials: {
          provider: 'cloudflare',
          values: { apiToken: 'new-token' },
        },
      });
      const transaction = db.transaction.bind(db);
      const failure = vi
        .spyOn(db, 'transaction')
        .mockImplementationOnce((run) =>
          transaction(async (tx) => {
            await run(tx);
            throw new Error('commit failed');
          }),
        );
      await expect(
        svc.confirm(pending.applyId, pending.confirmToken),
      ).rejects.toThrow('commit failed');
      expect((await loadEdgeDnsCredentials(db))?.values.apiToken).toBe(
        'old-token',
      );
      expect((await svc.getStatus()).pendingApply?.applyId).toBe(
        pending.applyId,
      );
      failure.mockRestore();
      await svc.confirm(pending.applyId, pending.confirmToken);
      expect((await loadEdgeDnsCredentials(db))?.values.apiToken).toBe(
        'new-token',
      );
    } finally {
      svc.onModuleDestroy();
    }
  });

  it('terminates on adapt communication failure without creating a candidate', async () => {
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    caddy.adaptCaddyfile.mockRejectedValue(
      new Error('socket closed with secret-token'),
    );
    const svc = new EdgeService(
      fake.database,
      {
        lockExpectedDomainInTx: vi.fn(async () => undefined),
        getStagedDomain: vi.fn(async () => null),
        getDomain: () => null,
      } as never,
      caddy as never,
    );
    await expect(
      svc.apply({ config: createDefaultEdgeConfig() }),
    ).rejects.toThrow('supervised restart');
    expect(fake.settings.has(EDGE_PENDING_APPLY_SETTING_KEY)).toBe(false);
    expect(caddy.loadCaddyfile).not.toHaveBeenCalled();
  });

  it('fails closed when the bundled Caddy cannot become ready on cold start', async () => {
    writeFileSync(
      join(dataDir, 'data/startup.json'),
      JSON.stringify({ runtime: 'docker' }),
    );
    const caddy = {
      ...createCaddyMock(),
      waitUntilReady: vi.fn().mockRejectedValue(new Error('not ready')),
    };
    const svc = new EdgeService(
      createFakeDb().database,
      {} as never,
      caddy as never,
    );
    await expect(svc.onModuleInit()).rejects.toThrow('supervised restart');
    expect(caddy.waitUntilReady).toHaveBeenCalledTimes(1);
    expect(caddy.loadCaddyfile).not.toHaveBeenCalled();
  });

  it('fails startup if loading the confirmed configuration is rejected', async () => {
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    caddy.loadCaddyfile.mockRejectedValue(new Error('cannot load'));
    const svc = new EdgeService(
      fake.database,
      {
        lockExpectedDomainInTx: vi.fn(async () => undefined),
        getStagedDomain: vi.fn(async () => null),
        getDomain: () => null,
      } as never,
      caddy as never,
    );
    await expect(svc.onModuleInit()).rejects.toThrow('supervised restart');
    expect(caddy.loadCaddyfile).toHaveBeenCalledTimes(1);
  });

  it('rechecks expiry after waiting for the identity lock', async () => {
    vi.useFakeTimers();
    const fake = createFakeDb();
    const identity = {
      getDomain: () => null,
      getStagedDomain: async () => null,
      lockExpectedDomainInTx: async () => {
        vi.setSystemTime(Date.now() + 5001);
      },
    };
    const svc = new EdgeService(
      fake.database,
      identity as never,
      createCaddyMock() as never,
    );
    try {
      const pending = await svc.apply({
        config: createDefaultEdgeConfig(),
        confirmTimeoutMs: 5000,
      });
      await expect(
        svc.confirm(pending.applyId, pending.confirmToken),
      ).rejects.toThrow('confirmation has expired');
      expect((await svc.getStatus()).pendingApply?.applyId).toBe(
        pending.applyId,
      );
      expect(fake.settings.has(EDGE_CONFIG_SETTING_KEY)).toBe(false);
    } finally {
      svc.onModuleDestroy();
    }
  });

  it('rejects apply when Caddy /adapt fails without loading', async () => {
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    caddy.adaptCaddyfile.mockResolvedValueOnce({
      ok: false as never,
      error: 'syntax error',
    } as never);
    const identity = {
      lockExpectedDomainInTx: vi.fn(async () => undefined),
      getStagedDomain: vi.fn(async () => null),
      getDomain: vi.fn(async () => 'chat.example.com'),
      discardCapturedDraft: vi.fn(async () => undefined),
    };
    const svc = new EdgeService(
      fake.database,
      identity as never,
      caddy as unknown as CaddyAdminClient,
    );

    await expect(
      svc.apply({
        config: {
          mode: 'standard',
          webDomain: 'chat.example.com',
          lanDomain: null,
          httpsPort: 443,
          tls: { mode: 'acme-http', acmeEmail: null, dnsProvider: null },
          clientCerts: false,
          adminLanOnly: false,
          bootstrapPort: 7667,
          bootstrapAccess: 'all',
        },
      }),
    ).rejects.toThrow(/Caddy configuration validation failed/);
    expect(caddy.loadCaddyfile).not.toHaveBeenCalled();
    svc.onModuleDestroy();
  });
});
