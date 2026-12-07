import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { LOCAL_FEDERATION_IDENTITY_ACTIVATED } from './local-federation-identity.events.js';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import type { DatabaseService } from '../database/database.service.js';
import {
  account,
  encryptedSecret,
  identityNamespace,
  localFederationRoot,
  localFederationSigningKey,
  localFederationSigningState,
  messageThread,
} from '../database/schema.js';
import {
  isValidRootKeyEntry,
  verifySigningCertificate,
} from './federation-certificate.js';
import {
  decryptSettingValue,
  isEncryptedSettingEnvelope,
} from '../common/settings-secret/settings-secret.js';
import { KeypairService } from './keypair.service.js';

// Injected collaborators for the (0, 0) announcement path: the change store
// and the SSE wake are mocked at module level; tests that care about them
// assert on the mocks directly.
const changes = {
  recordNamespaceChangeInTx: vi.fn(async () => 7n),
  recordClientChangeInTx: vi.fn(async () => 11n),
  readFeedEndId: vi.fn(async () => 7n),
};
const sse = { notifyProfileNamespaceChange: vi.fn() };
let events: EventEmitter2;

interface FakeRootRow {
  id: number;
  rootPublicKey: string;
  notBefore: Date;
  notAfter: Date;
  claimable: boolean;
  unpublishedAt: Date | null;
  createdAt: Date;
}

interface FakeSigningKeyRow {
  rootId: number;
  keyName: string;
  publicKey: string;
  createdAt: Date;
  notBefore: Date;
  notAfter: Date;
}

interface FakeSigningStateRow {
  id: number;
  currentKeyName: string;
  plannedSwitchAt: Date | null;
  plannedSuccessorKeyName: string | null;
  updatedAt: Date;
}

interface FakeHandle {
  database: DatabaseService;
  getRoots: () => FakeRootRow[];
  getKeys: () => FakeSigningKeyRow[];
  getSecrets: () => Map<string, string>;
  getState: () => FakeSigningStateRow | undefined;
  setKeys: (rows: FakeSigningKeyRow[]) => void;
  setDomain: (domain: string | null) => void;
}

/** Rebuilds the SQL text of a Drizzle `sql` fragment; interpolated values appear
 *  as parameters. Only the advisory-lock and history probes reach execute(). */
function interpretSql(fragment: unknown): string {
  const chunks = (fragment as { queryChunks?: unknown[] }).queryChunks ?? [];
  let text = '';
  for (const chunk of chunks) {
    const record = chunk as { value?: unknown };
    if (
      chunk !== null &&
      typeof chunk === 'object' &&
      Array.isArray(record.value) &&
      record.value.every((part) => typeof part === 'string')
    ) {
      text += (record.value as string[]).join('');
    } else {
      text += '?';
    }
  }
  return text;
}

let nextRootId = 1;

/** Extract root-row ids referenced by an eq(localFederationRoot.id, n) condition. */
function fakeRootsById(condition: unknown): number[] {
  const chunks = (condition as { queryChunks?: unknown[] }).queryChunks ?? [];
  const ids: number[] = [];
  for (const chunk of chunks) {
    const record = chunk as { value?: unknown };
    if (
      typeof chunk === 'object' &&
      chunk !== null &&
      !Array.isArray(chunk) &&
      record.value !== undefined &&
      typeof record.value === 'number'
    ) {
      ids.push(record.value as number);
    }
  }
  return ids;
}

function fakeDatabase(options: { hasHistory?: boolean } = {}): FakeHandle {
  let roots: FakeRootRow[] = [];
  let keys: FakeSigningKeyRow[] = [];
  const secrets = new Map<string, string>();
  let state: FakeSigningStateRow | undefined;
  let localNamespace: { id: number; domain: string | null } | undefined = {
    id: 0,
    domain: 'node-a.example',
  };

  const db = {
    query: {
      encryptedSecret: {
        findMany: async () =>
          [...secrets.entries()].map(([key, envelope]) => ({ key, envelope })),
      },
      identityNamespace: {
        findFirst: async () =>
          localNamespace ? { ...localNamespace } : undefined,
      },
      localFederationRoot: {
        findMany: async () => roots.map((root) => ({ ...root })),
        findFirst: async () => (roots[0] ? { ...roots[0]! } : undefined),
      },
      localFederationSigningKey: {
        findMany: async () => keys.map((key) => ({ ...key })),
      },
      localFederationSigningState: {
        findFirst: async () => (state ? { ...state } : undefined),
      },
    },
    execute: async (fragment: unknown) => {
      const text = interpretSql(fragment);
      if (text.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (text.includes('hasHistory')) {
        return { rows: [{ hasHistory: options.hasHistory ?? false }] };
      }
      throw new Error(`fake database cannot interpret SQL: ${text}`);
    },
    insert: (table: unknown) => ({
      values: (values: object) => {
        if (table === localFederationRoot) {
          const row = {
            ...(values as Omit<FakeRootRow, 'id' | 'createdAt'>),
            id: nextRootId++,
            createdAt: new Date(),
          } as FakeRootRow;
          roots.push(row);
          return { returning: async () => [{ id: row.id }] };
        }
        if (table === localFederationSigningKey) {
          keys.push(values as FakeSigningKeyRow);
          return Promise.resolve();
        }
        if (table === localFederationSigningState) {
          state = values as FakeSigningStateRow;
          return Promise.resolve();
        }
        if (table === encryptedSecret) {
          const row = values as { key: string; envelope: string };
          secrets.set(row.key, row.envelope);
          return {
            onConflictDoUpdate: async () => undefined,
          };
        }
        if (table === identityNamespace) {
          localNamespace = values as { id: number; domain: string };
          return Promise.resolve();
        }
        throw new Error('unexpected insert target');
      },
    }),
    update: (table: unknown) => ({
      set: (values: object) => ({
        where: async (condition: unknown) => {
          if (table === localFederationSigningState) {
            if (!state) throw new Error('no signing state to update');
            state = { ...state, ...(values as FakeSigningStateRow) };
            return;
          }
          if (table === localFederationRoot) {
            const ids = fakeRootsById(condition);
            const updates = values as Partial<FakeRootRow>;
            roots = roots.map((root) =>
              ids.length === 0 || ids.includes(root.id)
                ? { ...root, ...updates }
                : root,
            );
            return;
          }
          if (table === identityNamespace) {
            if (!localNamespace) throw new Error('local namespace is missing');
            localNamespace = { ...localNamespace, ...values };
            return;
          }
          if (table === account || table === messageThread) return;
          throw new Error('unexpected update target');
        },
      }),
    }),
    transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      callback(db),
  };

  return {
    database: { db } as never,
    getRoots: () => roots,
    getKeys: () => keys,
    getSecrets: () => secrets,
    getState: () => state,
    setKeys: (rows) => {
      keys = rows;
    },
    setDomain: (domain) => {
      if (!localNamespace) throw new Error('local namespace is missing');
      localNamespace = { ...localNamespace, domain };
    },
  };
}

const startup = vi.hoisted(() => ({
  federation: {} as Record<string, number>,
}));
vi.mock('../common/startup-config.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../common/startup-config.js')>();
  return {
    ...actual,
    readStartupConfig: () =>
      actual.parseStartupConfig({ federation: startup.federation }),
  };
});
vi.mock('../auth/jwt-secret.js', () => ({
  resolveFileSecret: () => 'isolated-keypair-test-key',
  reportGeneratedSecrets: () => {},
}));

describe('KeypairService database-backed identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    events = new EventEmitter2();
    nextRootId = 1;
    startup.federation = {};
  });

  afterEach(() => {
    startup.federation = {};
    vi.useRealTimers();
  });

  function setRotationTimings(): void {
    startup.federation = {
      signingKeyLifetimeMs: 600,
      clockSkewBudgetMs: 10,
      successorPrepublicationMs: 100,
      predecessorRetentionMs: 100,
    };
  }

  it('bootstraps a claimable root epoch, initial signing key, and selection state', async () => {
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();

    expect(service.getStatus()).toEqual({ available: true });
    const root = fake.getRoots()[0];
    const key = fake.getKeys()[0];
    const state = fake.getState();
    expect(root).not.toHaveProperty('domain');
    expect(service.getIdentityDomain()).toBe('node-a.example');
    expect(root?.rootPublicKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    const rootSecret = fake
      .getSecrets()
      .get(`local-federation-root:${root!.rootPublicKey}`);
    expect(rootSecret).toBeDefined();
    expect(isEncryptedSettingEnvelope(JSON.parse(rootSecret!))).toBe(true);
    expect(root?.claimable).toBe(true);
    expect(key?.rootId).toBe(root?.id);
    expect(key?.keyName).toMatch(/^k-[A-Za-z0-9_-]{20}$/);
    expect(state).toMatchObject({
      id: 0,
      currentKeyName: key?.keyName,
      plannedSwitchAt: null,
      plannedSuccessorKeyName: null,
    });
    expect(state).not.toHaveProperty('domain');
    expect(service.getKeyId()).toBe(`node-a.example/${key?.keyName}`);
    expect(service.getRootPublicKeyB64()).toBe(root?.rootPublicKey);

    // The published group has exactly this root; the certificate names it and
    // verifies under it.
    const group = service.getRootGroup();
    expect(group).toHaveLength(1);
    expect(group[0]?.ed25519).toBe(root?.rootPublicKey);
    const certificates = service.getSigningKeyCertificates();
    expect(certificates).toHaveLength(1);
    expect(certificates[0]?.keyId).toBe(`node-a.example/${key?.keyName}`);
    expect(certificates[0]?.root).toBe(root?.rootPublicKey);
    expect(
      verifySigningCertificate(certificates[0]!, service.getRootPublicKeyB64()),
    ).toBe(true);
  });

  it('publishes activation only after the confirmed identity and client change are ready', async () => {
    vi.useFakeTimers();
    const fake = fakeDatabase();
    fake.setDomain(null);
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    const activated = vi.fn(() => {
      expect(service.getIdentityDomain()).toBe('confirmed.example');
      expect(changes.recordClientChangeInTx).toHaveBeenCalledOnce();
      expect(sse.notifyProfileNamespaceChange).toHaveBeenCalledWith(11n);
    });
    events.on(LOCAL_FEDERATION_IDENTITY_ACTIVATED, activated);
    await service.initialize();
    expect(service.getStatus()).toMatchObject({
      available: false,
      unbound: true,
    });
    expect(activated).not.toHaveBeenCalled();

    fake.setDomain('confirmed.example');
    await service.activateConfirmedIdentity();
    expect(activated).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    service.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not publish activation when the identity is unbound or its client change fails', async () => {
    vi.useFakeTimers();
    const fake = fakeDatabase();
    fake.setDomain(null);
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    const activated = vi.fn();
    events.on(LOCAL_FEDERATION_IDENTITY_ACTIVATED, activated);
    await service.activateConfirmedIdentity();
    expect(changes.recordClientChangeInTx).not.toHaveBeenCalled();
    expect(activated).not.toHaveBeenCalled();

    fake.setDomain('confirmed.example');
    changes.recordClientChangeInTx.mockRejectedValueOnce(
      new Error('change commit failed'),
    );
    await expect(service.activateConfirmedIdentity()).rejects.toThrow(
      'change commit failed',
    );
    expect(activated).not.toHaveBeenCalled();
    expect(sse.notifyProfileNamespaceChange).not.toHaveBeenCalled();
    service.onModuleDestroy();
  });

  it('does not rearm maintenance or publish activation after destruction during initialization', async () => {
    vi.useFakeTimers();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    const activated = vi.fn();
    events.on(LOCAL_FEDERATION_IDENTITY_ACTIVATED, activated);
    const activation = service.activateConfirmedIdentity();
    service.onModuleDestroy();
    service.onModuleDestroy();
    await activation;
    expect(activated).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shares one initialization promise across concurrent callers', async () => {
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    const calls = [
      service.initialize(),
      service.initialize(),
      service.waitUntilInitialized(),
    ];
    await Promise.all(calls);
    expect(fake.getRoots()).toHaveLength(1);
    expect(fake.getKeys()).toHaveLength(1);
    expect(service.getStatus()).toEqual({ available: true });
  });

  it('keeps the same identity and current key across restarts', async () => {
    const fake = fakeDatabase();
    const first = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await first.initialize();
    const keyId = first.getKeyId();
    const rootPublicKey = first.getRootPublicKeyB64();

    const second = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await second.initialize();
    expect(second.getKeyId()).toBe(keyId);
    expect(second.getRootPublicKeyB64()).toBe(rootPublicKey);
    expect(fake.getRoots()).toHaveLength(1);
    expect(fake.getKeys()).toHaveLength(1);
  });

  it('never regenerates an identity when federation history exists', async () => {
    const fake = fakeDatabase({ hasHistory: true });
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();

    expect(service.getStatus()).toEqual({
      available: false,
      reason:
        'federation history exists but the local root-identity rows are missing; restore the database from backup',
    });
    expect(fake.getRoots()).toHaveLength(0);
    expect(fake.getKeys()).toHaveLength(0);
    expect(() => service.getKeyId()).toThrow(BusinessException);
  });

  it('does not rename the identity when startup configuration changes', async () => {
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    const keyId = service.getKeyId();
    service.onModuleDestroy();
    startup.federation = { keyRefreshPollMs: 2000 };
    const reloaded = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await reloaded.initialize();
    expect(reloaded.getIdentityDomain()).toBe('node-a.example');
    expect(reloaded.getKeyId()).toBe(keyId);
    expect(changes.recordClientChangeInTx).not.toHaveBeenCalled();
    reloaded.onModuleDestroy();
  });

  it('preserves a prepublished successor and switches on the original schedule after renaming', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const first = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await first.initialize();
    vi.setSystemTime(1_700_000_000_420);
    await first.maintain();
    const stateBefore = structuredClone(fake.getState());
    const keysBefore = structuredClone(fake.getKeys());
    const certificatesBefore = first.getSigningKeyCertificates();
    expect(stateBefore?.plannedSuccessorKeyName).not.toBeNull();
    first.onModuleDestroy();

    fake.setDomain('node-b.example');
    const renamed = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await renamed.initialize();
    expect(fake.getState()).toEqual(stateBefore);
    expect(fake.getKeys()).toEqual(keysBefore);
    const certificatesAfter = renamed.getSigningKeyCertificates();
    expect(certificatesAfter).toHaveLength(2);
    for (const [index, certificate] of certificatesAfter.entries()) {
      expect(certificate).toMatchObject({
        ...certificatesBefore[index],
        keyId: certificatesBefore[index]!.keyId.replace(
          'node-a.example/',
          'node-b.example/',
        ),
        authorizationSignature: expect.any(String),
      });
      expect(verifySigningCertificate(certificate, certificate.root)).toBe(
        true,
      );
    }

    vi.setSystemTime(1_700_000_000_505);
    await renamed.maintain();
    expect(renamed.getKeyId()).toBe(
      `node-b.example/${stateBefore!.plannedSuccessorKeyName}`,
    );
    expect(fake.getKeys()).toEqual(keysBefore);
    expect(fake.getState()?.plannedSuccessorKeyName).toBeNull();
    renamed.onModuleDestroy();
  });

  it('does not reannounce or replace certificates when startup configuration changes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const fake = fakeDatabase();
    const boot = async () => {
      const service = new KeypairService(
        fake.database,
        changes as never,
        sse as never,
        events,
      );
      await service.initialize();
      service.onModuleDestroy();
      return service;
    };
    const original = await boot();
    const certificateBefore = original.getSigningKeyCertificates();
    const keysBefore = structuredClone(fake.getKeys());
    vi.clearAllMocks();
    await boot();
    expect(changes.recordNamespaceChangeInTx).not.toHaveBeenCalled();
    expect(changes.recordClientChangeInTx).not.toHaveBeenCalled();

    startup.federation = { keyRefreshPollMs: 2000 };
    const unchanged = await boot();
    expect(unchanged.getIdentityDomain()).toBe('node-a.example');
    expect(unchanged.getSigningKeyCertificates()).toEqual(certificateBefore);
    expect(fake.getKeys()).toEqual(keysBefore);
    expect(changes.recordClientChangeInTx).not.toHaveBeenCalled();
  });

  it('reloads the namespace-0 domain rather than using configuration during maintenance', async () => {
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    const originalKey = structuredClone(fake.getKeys());
    fake.setDomain('persisted.example');
    startup.federation = { keyRefreshPollMs: 3000 };
    await service.maintain();
    expect(service.getIdentityDomain()).toBe('persisted.example');
    expect(service.getKeyId()).toBe(
      `persisted.example/${originalKey[0]!.keyName}`,
    );
    expect(fake.getKeys()).toEqual(originalKey);
    service.onModuleDestroy();
  });

  it('never exposes retained private root keys in administration responses', async () => {
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    const roots = service.getRootEpochs();
    expect(roots).toHaveLength(1);
    expect(roots[0]).not.toHaveProperty('rootPrivateKey');
    expect(roots[0]).toMatchObject({
      domain: 'node-a.example',
      rootPublicKey: fake.getRoots()[0]!.rootPublicKey,
    });
    expect(JSON.stringify(roots)).not.toMatch(/privateKey/i);
    service.onModuleDestroy();
  });

  it('rotates signing keys through plan and switch while retaining the predecessor', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();

    const firstKey = fake.getKeys()[0]!;
    expect(service.getKeyId()).toBe(`node-a.example/${firstKey.keyName}`);
    expect(service.getSigningKeyCertificates()).toHaveLength(1);

    // Entering the rotation window plans a successor without switching.
    vi.setSystemTime(1_700_000_000_420);
    await service.maintain();
    const secondKey = fake
      .getKeys()
      .find((key) => key.keyName !== firstKey.keyName)!;
    expect(secondKey.notBefore.getTime()).toBe(1_700_000_000_420);
    expect(secondKey.notAfter.getTime() - secondKey.notBefore.getTime()).toBe(
      600,
    );
    const plannedState = fake.getState();
    // plannedSwitchAt = max(current.notAfter - retention, now + skew) = t0+500
    expect(plannedState?.plannedSwitchAt?.getTime()).toBe(1_700_000_000_500);
    expect(plannedState?.plannedSuccessorKeyName).toBe(secondKey.keyName);
    expect(service.getKeyId()).toBe(`node-a.example/${firstKey.keyName}`);
    expect(service.getSigningKeyCertificates()).toHaveLength(2);

    // After the planned switch the successor is the only new-request signer; the
    // predecessor remains published for verification.
    vi.setSystemTime(1_700_000_000_505);
    await service.maintain();
    expect(service.getKeyId()).toBe(`node-a.example/${secondKey.keyName}`);
    expect(fake.getState()?.currentKeyName).toBe(secondKey.keyName);
    expect(fake.getState()?.plannedSuccessorKeyName).toBeNull();
    expect(service.getSigningKeyCertificates()).toHaveLength(2);
    expect(
      service
        .getSigningKeyCertificates()
        .every((certificate) =>
          verifySigningCertificate(certificate, service.getRootPublicKeyB64()),
        ),
    ).toBe(true);

    // Past the predecessor's notAfter its row is retained forever — private
    // material included — while publication drops it.
    vi.setSystemTime(1_700_000_000_610);
    await service.maintain();
    expect(fake.getKeys().map((key) => key.keyName)).toEqual(
      expect.arrayContaining([firstKey.keyName, secondKey.keyName]),
    );
    expect(service.getSigningKeyCertificates()).toHaveLength(1);
  }, 20_000);

  it('recovers under the unchanged root when the current key expired without a successor', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    const rootPublicKey = service.getRootPublicKeyB64();
    const originalKeyId = service.getKeyId();

    // A simulated outage ran the wall clock past the key's notAfter with no
    // maintenance in between; the persisted row now advertises an expired key.
    vi.setSystemTime(1_700_000_002_000);
    fake.setKeys(
      fake.getKeys().map((key) => ({
        ...key,
        notAfter: new Date(1_700_000_000_600),
      })),
    );
    await service.maintain();

    expect(service.getStatus()).toEqual({ available: true });
    expect(service.getRootPublicKeyB64()).toBe(rootPublicKey);
    expect(service.getKeyId()).not.toBe(originalKeyId);
    expect(
      fake.getKeys().map((key) => `node-a.example/${key.keyName}`),
    ).toContain(originalKeyId);
    const certificates = service.getSigningKeyCertificates();
    expect(certificates).toHaveLength(1);
    expect(verifySigningCertificate(certificates[0]!, rootPublicKey)).toBe(
      true,
    );
    expect(`node-a.example/${fake.getState()?.currentKeyName}`).toBe(
      certificates[0]?.keyId,
    );
  }, 20_000);

  it('rejects signing outside the current key validity interval', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();

    // Move the wall clock past the current key's notAfter without running
    // maintenance, so the cached snapshot still selects an expired key.
    vi.setSystemTime(1_700_000_002_000);
    expect(() => service.getPrivateKey()).toThrow(BusinessException);
    try {
      service.getKeyId();
      expect.unreachable('getKeyId must refuse to sign with an expired key');
    } catch (error) {
      expect((error as BusinessException).bizCode).toBe(
        BusinessCode.FEDERATION_LOCAL_IDENTITY_LOST,
      );
    }
  });

  it('rotates the root epoch with immediate certificate revocation', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    const previousRoot = fake.getRoots()[0]!;
    const previousRootKey = previousRoot.rootPublicKey;

    // Advance so a second signing key exists under the old root.
    vi.setSystemTime(1_700_000_000_420);
    await service.initialize();
    const oldRootKeyCount = fake.getKeys().length;

    vi.setSystemTime(1_700_000_000_430);
    const result = await service.rotateRoot();
    expect(result.previousRootId).toBe(previousRoot.id);
    expect(fake.getRoots()).toHaveLength(2);
    expect(fake.getRoots().filter((root) => root.claimable)).toHaveLength(1);
    expect(service.getRootPublicKeyB64()).toBe(result.newRootPublicKey);
    expect(result.newRootPublicKey).not.toBe(previousRootKey);

    // All keys ever generated are retained, including under the old root.
    expect(fake.getKeys().length).toBe(oldRootKeyCount + 1);
    expect(
      fake.getKeys().every((key) => {
        const stored = fake
          .getSecrets()
          .get(`local-federation-signing-key:${key.keyName}`);
        return Boolean(
          stored && isEncryptedSettingEnvelope(JSON.parse(stored)),
        );
      }),
    ).toBe(true);

    // The published group still contains the predecessor; the published
    // certificates are only successor-authorized — removal is the revocation.
    const group = service.getRootGroup();
    expect(group.map((entry) => entry.ed25519)).toEqual(
      expect.arrayContaining([previousRootKey, result.newRootPublicKey]),
    );
    const certificates = service.getSigningKeyCertificates();
    expect(certificates.length).toBeGreaterThanOrEqual(1);
    expect(
      certificates.every(
        (certificate) => certificate.root === result.newRootPublicKey,
      ),
    ).toBe(true);
    expect(
      certificates.every((certificate) =>
        verifySigningCertificate(certificate, certificate.root),
      ),
    ).toBe(true);

    // Sealed challenges under the retired root stay openable: the retained
    // private key is resolvable by public key for both roots.
    expect(service.isRetainedPublicKey(previousRootKey)).toBe(true);
    expect(service.isRetainedPublicKey(result.newRootPublicKey)).toBe(true);
    const previousRootSecret = fake
      .getSecrets()
      .get(`local-federation-root:${previousRootKey}`)!;
    expect(service.getRetainedPrivateKey(previousRootKey)).toEqual(
      Uint8Array.from(
        Buffer.from(
          decryptSettingValue(
            JSON.parse(previousRootSecret),
            `local-federation-root:${previousRootKey}`,
          ),
          'base64',
        ),
      ),
    );
    const retiredSigningKey = fake
      .getKeys()
      .find((key) => key.rootId === previousRoot.id)!;
    const retiredSigningSecret = fake
      .getSecrets()
      .get(`local-federation-signing-key:${retiredSigningKey.keyName}`)!;
    expect(service.getRetainedPrivateKey(retiredSigningKey.publicKey)).toEqual(
      Uint8Array.from(
        Buffer.from(
          decryptSettingValue(
            JSON.parse(retiredSigningSecret),
            `local-federation-signing-key:${retiredSigningKey.keyName}`,
          ),
          'base64',
        ),
      ),
    );
    expect(service.isRetainedPublicKey('A'.repeat(43) + '=')).toBe(false);
  }, 20_000);

  it('refuses to unpublish the claimable root or a still-valid predecessor', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    const claimableId = fake.getRoots()[0]!.id;
    await expect(service.unpublishRoot(claimableId)).rejects.toThrow(
      /claimable/,
    );

    vi.setSystemTime(1_700_000_000_430);
    const rotation = await service.rotateRoot();
    await expect(service.unpublishRoot(rotation.newRootId)).rejects.toThrow(
      /claimable/,
    );
    // The predecessor root's validity (default 3650 days) still runs; an
    // operator may only unpublish after it expired or adoption completed —
    // here it is still valid, so the guard fires.
    await expect(
      service.unpublishRoot(rotation.previousRootId),
    ).rejects.toThrow(/still-valid/);
    expect(service.getRootGroup()).toHaveLength(2);
  }, 20_000);

  it('announces a replacement on the client feed in one transaction and wakes devices after commit', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    vi.clearAllMocks();

    const rotation = await service.rotateRoot();

    // Only the (0, 0) client change (devices re-resolve the pair) runs
    // inside the replacement transaction; peers adopt the new root through
    // the verified root-rotation exchange, not the namespace feed.
    expect(changes.recordNamespaceChangeInTx).not.toHaveBeenCalled();
    expect(changes.recordClientChangeInTx).toHaveBeenCalledTimes(1);
    expect(changes.recordClientChangeInTx).toHaveBeenCalledWith(
      expect.anything(),
      { publisherNamespaceId: 0, profileNamespaceId: 0 },
    );
    // The wake broadcasts the allocated client change id after commit, and
    // the admin answer carries it as a decimal string.
    expect(sse.notifyProfileNamespaceChange).toHaveBeenCalledTimes(1);
    expect(sse.notifyProfileNamespaceChange).toHaveBeenCalledWith(11n);
    expect(rotation.clientChangeId).toBe('11');
  }, 20_000);

  it('serves a federation-valid roots group after a rotation: intervals, uniqueness, and certificate enclosure', async () => {
    // The discovery document is consumed by the discovery-side validators
    // (federation-certificate.ts / discovery.service.ts); this test replays
    // exactly those acceptance rules against our own published surface after
    // an administrator-triggered replacement, using the real validators.
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    setRotationTimings();
    const fake = fakeDatabase();
    const service = new KeypairService(
      fake.database,
      changes as never,
      sse as never,
      events,
    );
    await service.initialize();
    vi.setSystemTime(1_700_000_000_430);
    const rotation = await service.rotateRoot();
    const now = Date.now();

    const group = service.getRootGroup();
    // Rotation never cleans up: the predecessor stays published alongside the
    // successor, deterministically ordered by notBefore.
    expect(group).toHaveLength(2);
    expect(group.map((entry) => entry.ed25519)).toEqual([
      expect.any(String),
      rotation.newRootPublicKey,
    ]);
    for (let i = 1; i < group.length; i += 1)
      expect(group[i]!.notBefore).toBeGreaterThanOrEqual(
        group[i - 1]!.notBefore,
      );

    // Per-entry structural rules: canonical base64 key, safe-integer
    // half-open validity interval, notBefore < notAfter.
    for (const entry of group) expect(isValidRootKeyEntry(entry)).toBe(true);

    // Document-level rules: unique keys, and at least one currently valid
    // root. The predecessor is usually also still valid — that is exactly
    // why it stays published for peers in the adoption window — but the
    // claimable successor must always be among the currently valid roots.
    expect(new Set(group.map((entry) => entry.ed25519)).size).toBe(
      group.length,
    );
    const currentlyValid = group.filter(
      (entry) => entry.notBefore <= now && now < entry.notAfter,
    );
    expect(currentlyValid.length).toBeGreaterThanOrEqual(1);
    expect(currentlyValid.map((entry) => entry.ed25519)).toContain(
      service.getRootPublicKeyB64(),
    );

    // Certificate rules: every published certificate must name a root from
    // the group, verify under it, and keep its interval enclosed by that
    // root's interval.
    const byKey = new Map(group.map((entry) => [entry.ed25519, entry]));
    for (const certificate of service.getSigningKeyCertificates()) {
      const authorizing = byKey.get(certificate.root);
      expect(authorizing).toBeDefined();
      expect(certificate.notBefore).toBeGreaterThanOrEqual(
        authorizing!.notBefore,
      );
      expect(certificate.notAfter).toBeLessThanOrEqual(authorizing!.notAfter);
      expect(verifySigningCertificate(certificate, certificate.root)).toBe(
        true,
      );
    }
  }, 20_000);
});
