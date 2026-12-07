import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createTestApp } from './support/app.js';
import { DatabaseService } from '../src/database/database.service.js';
import { EdgeService } from '../src/edge/edge.service.js';
import { CaddyAdminClient } from '../src/edge/caddy-admin.client.js';
import { createDefaultEdgeConfig } from '../src/edge/edge-config.types.js';
import {
  loadEdgeDnsCredentials,
  loadPendingEdgeApply,
  saveEdgeDnsCredentials,
} from '../src/edge/edge-config.store.js';
import {
  encryptedSecret,
  systemSetting,
  identityNamespace,
} from '../src/database/schema.js';
import { eq, sql } from 'drizzle-orm';
import { DeploymentIdentityService } from '../src/deployment-identity/deployment-identity.service.js';
import { DEPLOYMENT_IDENTITY_SCOPE_KEY } from '../src/deployment-identity/deployment-identity-lock.js';
import { loadEdgeConfig } from '../src/edge/edge-config.store.js';

vi.mock('../src/edge/edge-fatal.js', () => ({
  fatalEdgeFailure: () => {
    throw new Error('supervised restart');
  },
}));

describe('Durable edge recovery with PostgreSQL', () => {
  let app: NestFastifyApplication;
  let database: DatabaseService;
  let edge: EdgeService;
  const caddy = {
    getSocketPath: () => '/unused-isolated-caddy.sock',
    isReachable: vi.fn(async () => false),
    adaptCaddyfile: vi.fn(async () => ({ ok: true })),
    loadCaddyfile: vi.fn(async (_config: string) => undefined),
  };

  beforeAll(async () => {
    ({ app, database } = await createTestApp((builder) => {
      builder.overrideProvider(CaddyAdminClient).useValue(caddy);
    }));
    edge = app.get(EdgeService);
  });
  beforeEach(async () => {
    edge.onModuleDestroy();
    await database.db.delete(systemSetting);
    await database.db.delete(encryptedSecret);
    await database.db
      .update(identityNamespace)
      .set({ domain: 'e2e-local.test' })
      .where(eq(identityNamespace.id, 0));
    app.get(DeploymentIdentityService).publishCommittedDomain('e2e-local.test');
    caddy.isReachable.mockResolvedValue(true);
    caddy.loadCaddyfile.mockReset().mockResolvedValue(undefined);
    await saveEdgeDnsCredentials(database.db, 'cloudflare', {
      apiToken: 'old-token',
    });
  });
  afterAll(async () => app.close());

  it('journals before external effects and keeps confirmed credentials across failed recovery', async () => {
    caddy.loadCaddyfile.mockImplementation(async () => {
      expect(await loadPendingEdgeApply(database.db)).not.toBeNull();
      throw new Error('ambiguous Caddy timeout');
    });
    await expect(
      edge.apply({
        config: createDefaultEdgeConfig(),
        dnsCredentials: {
          provider: 'cloudflare',
          values: { apiToken: 'new-token' },
        },
      }),
    ).rejects.toThrow('supervised restart');
    expect((await loadPendingEdgeApply(database.db))?.phase).toBe('loading');
    expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
      'old-token',
    );
    const stored = await database.db.select().from(encryptedSecret);
    expect(JSON.stringify(stored)).not.toContain('new-token');
    await expect(edge.rollback()).rejects.toThrow('supervised restart');
    expect((await loadPendingEdgeApply(database.db))?.phase).toBe(
      'rolling-back',
    );
    caddy.loadCaddyfile.mockResolvedValue(undefined);
    // The same startup path, not an in-process retry loop, finishes recovery.
    await edge.onModuleInit();
    expect(await loadPendingEdgeApply(database.db)).toBeNull();
    expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
      'old-token',
    );
    expect(
      (await database.db.select().from(encryptedSecret)).map((row) => row.key),
    ).not.toContain(
      stored.find((row) => row.key.startsWith('edge:pending-dns:'))?.key,
    );
  });

  it('renders and confirms the captured draft, preserving later staged edits', async () => {
    const identity = app.get(DeploymentIdentityService);
    await identity.stageDomain('candidate.example.com', { forceRebind: true });
    const first = await edge.apply({
      config: {
        ...createDefaultEdgeConfig(),
        mode: 'standard',
        httpsPort: 443,
        tls: { mode: 'acme-http', acmeEmail: null, dnsProvider: null },
      },
    });
    expect(caddy.loadCaddyfile.mock.calls[0][0]).toContain(
      'candidate.example.com',
    );
    expect(identity.getDomain()).toBe('e2e-local.test');
    await identity.stageDomain('later.example.com', { forceRebind: true });
    await edge.confirm(first.applyId, first.confirmToken);
    expect(identity.getDomain()).toBe('candidate.example.com');
    expect((await identity.getStagedDomain())?.domain).toBe(
      'later.example.com',
    );
    expect(
      (
        await database.db.query.identityNamespace.findFirst({
          where: eq(identityNamespace.id, 0),
        })
      )?.domain,
    ).toBe('candidate.example.com');
  });

  it('rolls back identity, secrets and edge together when the confirmation transaction fails', async () => {
    const identity = app.get(DeploymentIdentityService);
    await identity.stageDomain('candidate.example.com', { forceRebind: true });
    const first = await edge.apply({
      config: { ...createDefaultEdgeConfig(), bootstrapAccess: 'loopback' },
      dnsCredentials: {
        provider: 'cloudflare',
        values: { apiToken: 'new-token' },
      },
    });
    await database.db.execute(
      sql`CREATE FUNCTION reject_edge_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.key = 'edge.config' THEN RAISE EXCEPTION 'injected commit failure'; END IF; RETURN NEW; END $$`,
    );
    await database.db.execute(
      sql`CREATE TRIGGER reject_edge_confirmation BEFORE INSERT OR UPDATE ON "SystemSetting" FOR EACH ROW EXECUTE FUNCTION reject_edge_confirmation()`,
    );
    try {
      await expect(
        edge.confirm(first.applyId, first.confirmToken),
      ).rejects.toThrow();
      expect(
        (
          await database.db.query.identityNamespace.findFirst({
            where: eq(identityNamespace.id, 0),
          })
        )?.domain,
      ).toBe('e2e-local.test');
      expect(identity.getDomain()).toBe('e2e-local.test');
      expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
        'old-token',
      );
      expect((await loadEdgeConfig(database.db)).bootstrapAccess).toBe('all');
      expect((await loadPendingEdgeApply(database.db))?.applyId).toBe(
        first.applyId,
      );
      expect((await identity.getStagedDomain())?.domain).toBe(
        'candidate.example.com',
      );
    } finally {
      await database.db.execute(
        sql`DROP TRIGGER reject_edge_confirmation ON "SystemSetting"`,
      );
      await database.db.execute(sql`DROP FUNCTION reject_edge_confirmation()`);
    }
    await edge.confirm(first.applyId, first.confirmToken);
    expect(identity.getDomain()).toBe('candidate.example.com');
    expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
      'new-token',
    );
  });

  it('rollback consumes only its captured draft and preserves a later draft', async () => {
    const identity = app.get(DeploymentIdentityService);
    await identity.stageDomain('candidate.example.com', { forceRebind: true });
    await edge.apply({ config: createDefaultEdgeConfig() });
    await identity.stageDomain('later.example.com', { forceRebind: true });
    await edge.rollback();
    expect((await identity.getStagedDomain())?.domain).toBe(
      'later.example.com',
    );
    expect(identity.getDomain()).toBe('e2e-local.test');
  });

  it('keeps subsequent apply outside the post-commit activation interval', async () => {
    const identity = app.get(DeploymentIdentityService);
    await identity.stageDomain('candidate.example.com', { forceRebind: true });
    const first = await edge.apply({ config: createDefaultEdgeConfig() });
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const confirming = edge.confirm(
      first.applyId,
      first.confirmToken,
      async () => {
        expect(identity.getDomain()).toBe('candidate.example.com');
        entered();
        await gate;
      },
    );
    await started;
    caddy.adaptCaddyfile.mockClear();
    const next = edge.apply({ config: createDefaultEdgeConfig() });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      expect(caddy.adaptCaddyfile).not.toHaveBeenCalled();
    } finally {
      release();
    }
    await confirming;
    await next;
    expect(caddy.adaptCaddyfile).toHaveBeenCalledTimes(1);
    await edge.rollback();
  });

  it('preserves the committed state when runtime activation fails', async () => {
    const identity = app.get(DeploymentIdentityService);
    await identity.stageDomain('candidate.example.com', { forceRebind: true });
    const first = await edge.apply({
      config: createDefaultEdgeConfig(),
      dnsCredentials: {
        provider: 'cloudflare',
        values: { apiToken: 'new-token' },
      },
    });
    await expect(
      edge.confirm(first.applyId, first.confirmToken, async () => {
        throw new Error('activation failure');
      }),
    ).rejects.toThrow('supervised restart');
    expect(await loadPendingEdgeApply(database.db)).toBeNull();
    expect(identity.getDomain()).toBe('candidate.example.com');
    expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
      'new-token',
    );
    await edge.onModuleInit();
    expect(identity.getDomain()).toBe('candidate.example.com');
  });

  it('rejects edge-only confirmation if an independent writer changes identity', async () => {
    const first = await edge.apply({ config: createDefaultEdgeConfig() });
    await database.db
      .update(identityNamespace)
      .set({ domain: 'independent.example.com' })
      .where(eq(identityNamespace.id, 0));
    await expect(
      edge.confirm(first.applyId, first.confirmToken),
    ).rejects.toThrow('identity changed');
    expect((await loadPendingEdgeApply(database.db))?.applyId).toBe(
      first.applyId,
    );
  });

  it.each([false, true])(
    'handles first deployment from an unbound identity (concurrent bind: %s)',
    async (concurrentBind) => {
      await database.db
        .update(identityNamespace)
        .set({ domain: null })
        .where(eq(identityNamespace.id, 0));
      const identity = new DeploymentIdentityService(database);
      await identity.initialize();
      const isolatedEdge = new EdgeService(database, identity, caddy as never);
      try {
        expect(identity.getDomain()).toBeNull();
        await identity.stageDomain('first.example.com');
        const pending = await isolatedEdge.apply({
          config: {
            ...createDefaultEdgeConfig(),
            mode: 'standard',
            httpsPort: 443,
            tls: { mode: 'acme-http', acmeEmail: null, dnsProvider: null },
          },
        });
        expect(
          (await loadPendingEdgeApply(database.db))?.previousIdentityDomain,
        ).toBeNull();
        expect(caddy.loadCaddyfile.mock.calls[0][0]).toContain(
          'first.example.com',
        );
        if (concurrentBind) {
          await database.db
            .update(identityNamespace)
            .set({ domain: 'other.example.com' })
            .where(eq(identityNamespace.id, 0));
          await expect(
            isolatedEdge.confirm(pending.applyId, pending.confirmToken),
          ).rejects.toThrow('identity changed');
          expect((await loadEdgeConfig(database.db)).mode).toBe('bootstrap');
          expect(await loadPendingEdgeApply(database.db)).not.toBeNull();
          expect(identity.getDomain()).toBeNull();
        } else {
          await isolatedEdge.confirm(pending.applyId, pending.confirmToken);
          expect(identity.getDomain()).toBe('first.example.com');
          expect(
            (
              await database.db.query.identityNamespace.findFirst({
                where: eq(identityNamespace.id, 0),
              })
            )?.domain,
          ).toBe('first.example.com');
          expect(await identity.getStagedDomain()).toBeNull();
          expect((await loadEdgeConfig(database.db)).mode).toBe('standard');
        }
      } finally {
        isolatedEdge.onModuleDestroy();
      }
    },
  );

  it('rejects a token that expires during a real PostgreSQL identity-lock wait', async () => {
    const pending = await edge.apply({
      config: { ...createDefaultEdgeConfig(), bootstrapAccess: 'loopback' },
      confirmTimeoutMs: 1500,
    });
    // Isolate authorization from the recovery timer: a delayed timer must not
    // extend the token lifetime. The database lock below is real, not mocked.
    edge.onModuleDestroy();
    const blocker = await database.pool.connect();
    let confirmation: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      const {
        rows: [{ pid }],
      } = await blocker.query<{ pid: number }>(
        'SELECT pg_backend_pid() AS pid',
      );
      await blocker.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [DEPLOYMENT_IDENTITY_SCOPE_KEY],
      );
      confirmation = edge.confirm(pending.applyId, pending.confirmToken);
      const rejected = expect(confirmation).rejects.toThrow(
        'confirmation has expired',
      );
      await vi.waitFor(
        async () => {
          const waiting = await database.pool.query(
            'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND $1::integer = ANY(pg_blocking_pids(pid))',
            [pid],
          );
          expect(waiting.rowCount).toBeGreaterThan(0);
        },
        { timeout: 1000, interval: 10 },
      );
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, pending.deadlineAt - Date.now() + 20)),
      );
      await blocker.query('COMMIT');
      await rejected;
      expect((await loadEdgeConfig(database.db)).bootstrapAccess).toBe('all');
      expect((await loadPendingEdgeApply(database.db))?.applyId).toBe(
        pending.applyId,
      );
      expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
        'old-token',
      );
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await confirmation?.catch(() => undefined);
    }
    await edge.rollback();
  });

  it('rolls back all writes if a credential-row lock exhausts the confirmation deadline', async () => {
    const pending = await edge.apply({
      config: { ...createDefaultEdgeConfig(), bootstrapAccess: 'loopback' },
      dnsCredentials: {
        provider: 'cloudflare',
        values: { apiToken: 'new-token' },
      },
      confirmTimeoutMs: 1500,
    });
    edge.onModuleDestroy();
    const blocker = await database.pool.connect();
    let confirmation: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      const {
        rows: [{ pid }],
      } = await blocker.query<{ pid: number }>(
        'SELECT pg_backend_pid() AS pid',
      );
      await blocker.query(
        'SELECT key FROM "EncryptedSecret" WHERE key = $1 FOR NO KEY UPDATE',
        ['edge:dns-credentials'],
      );
      confirmation = edge.confirm(pending.applyId, pending.confirmToken);
      const rejected = expect(confirmation).rejects.toThrow(
        'confirmation has expired',
      );
      await vi.waitFor(
        async () => {
          const waiting = await database.pool.query(
            'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND $1::integer = ANY(pg_blocking_pids(pid))',
            [pid],
          );
          expect(waiting.rowCount).toBeGreaterThan(0);
        },
        { timeout: 1000, interval: 10 },
      );
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, pending.deadlineAt - Date.now() + 20)),
      );
      await blocker.query('COMMIT');
      await rejected;
      expect((await loadEdgeConfig(database.db)).bootstrapAccess).toBe('all');
      expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
        'old-token',
      );
      expect((await loadPendingEdgeApply(database.db))?.applyId).toBe(
        pending.applyId,
      );
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await confirmation?.catch(() => undefined);
    }
    await edge.rollback();
  });

  it('accepts exactly one of two concurrent confirmations and activates once', async () => {
    const identity = app.get(DeploymentIdentityService);
    await identity.stageDomain('once.example.com', { forceRebind: true });
    const pending = await edge.apply({ config: createDefaultEdgeConfig() });
    const activate = vi.fn(async () => undefined);
    const results = await Promise.allSettled([
      edge.confirm(pending.applyId, pending.confirmToken, activate),
      edge.confirm(pending.applyId, pending.confirmToken, activate),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const failed = results.find((result) => result.status === 'rejected');
    expect(failed?.status === 'rejected' && failed.reason.message).toContain(
      'No matching',
    );
    expect(activate).toHaveBeenCalledTimes(1);
    expect(identity.getDomain()).toBe('once.example.com');
    expect(await loadPendingEdgeApply(database.db)).toBeNull();
  });

  it.each(['confirm', 'rollback'] as const)(
    'serializes competing confirmation and rollback with %s first',
    async (first) => {
      const pending = await edge.apply({
        config: { ...createDefaultEdgeConfig(), bootstrapAccess: 'loopback' },
        dnsCredentials: {
          provider: 'cloudflare',
          values: { apiToken: 'new-token' },
        },
      });
      const confirm = () => edge.confirm(pending.applyId, pending.confirmToken);
      const rollback = () => edge.rollback();
      const results = await Promise.allSettled(
        first === 'confirm' ? [confirm(), rollback()] : [rollback(), confirm()],
      );
      expect(results[0].status).toBe('fulfilled');
      expect(results[1].status).toBe(
        first === 'confirm' ? 'fulfilled' : 'rejected',
      );
      expect((await loadEdgeConfig(database.db)).bootstrapAccess).toBe(
        first === 'confirm' ? 'loopback' : 'all',
      );
      expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
        first === 'confirm' ? 'new-token' : 'old-token',
      );
      expect(await loadPendingEdgeApply(database.db)).toBeNull();
    },
  );

  it('allows one pending apply and commits only that candidate secret', async () => {
    const first = await edge.apply({
      config: createDefaultEdgeConfig(),
      dnsCredentials: {
        provider: 'cloudflare',
        values: { apiToken: 'new-token' },
      },
    });
    await expect(
      edge.apply({ config: createDefaultEdgeConfig() }),
    ).rejects.toThrow('already pending');
    expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
      'old-token',
    );
    await edge.confirm(first.applyId, first.confirmToken);
    expect((await loadEdgeDnsCredentials(database.db))?.values.apiToken).toBe(
      'new-token',
    );
    expect(await loadPendingEdgeApply(database.db)).toBeNull();
    await expect(
      edge.confirm(first.applyId, first.confirmToken),
    ).rejects.toThrow('No matching');
  });
});
