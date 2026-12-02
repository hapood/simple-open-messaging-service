import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptedSecret, systemSetting } from '../database/schema.js';
import type { CaddyAdminClient } from './caddy-admin.client.js';
import { EdgeService } from './edge.service.js';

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

  return { database: { db } as never, settings, secrets };
}

describe('EdgeService', () => {
  let dataDir: string;
  let savedDataDir: string | undefined;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'soms-edge-svc-'));
    savedDataDir = process.env.SOMS_DATA_DIR;
    process.env.SOMS_DATA_DIR = dataDir;
  });

  afterEach(() => {
    vi.useRealTimers();
    if (savedDataDir === undefined) delete process.env.SOMS_DATA_DIR;
    else process.env.SOMS_DATA_DIR = savedDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  function createCaddyMock() {
    return {
      getSocketPath: () => '/tmp/soms/caddy-admin.sock',
      isReachable: vi.fn(async () => true),
      adaptCaddyfile: vi.fn(async () => ({ ok: true as const })),
      loadCaddyfile: vi.fn(async () => undefined),
    };
  }

  it('applies, validates via /adapt, loads, and confirms a new edge configuration', async () => {
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    const identity = { getDomain: vi.fn(async () => 'chat.example.com') };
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
        tls: { mode: 'acme-dns', acmeEmail: 'ops@example.com', dnsProvider: 'cloudflare' },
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

    await expect(svc.confirm(pending.applyId, 'wrong-token')).rejects.toThrow(
      /No matching pending edge configuration apply/,
    );
    const confirmed = await svc.confirm(pending.applyId, pending.confirmToken);
    expect(confirmed.mode).toBe('single-port');

    const status = await svc.getStatus();
    expect(status.config.mode).toBe('single-port');
    expect(status.pendingApply).toBeNull();
    expect(status.dnsCredentials).toEqual({
      configured: true,
      provider: 'cloudflare',
      fields: ['apiToken'],
    });
    svc.onModuleDestroy();
  });

  it('auto-rolls back when confirm deadline expires', async () => {
    vi.useFakeTimers();
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    const identity = { getDomain: vi.fn(async () => 'chat.example.com') };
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
        tls: { mode: 'acme-http', acmeEmail: 'ops@example.com', dnsProvider: null },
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

  it('rejects apply when Caddy /adapt fails without loading', async () => {
    const fake = createFakeDb();
    const caddy = createCaddyMock();
    caddy.adaptCaddyfile.mockResolvedValueOnce({
      ok: false as never,
      error: 'syntax error',
    } as never);
    const identity = { getDomain: vi.fn(async () => 'chat.example.com') };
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
