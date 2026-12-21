import { deleteDB, openDB } from 'idb';
import type { AccountSelfProfile } from '../../../../shared/account-state';
import type { ProfileDemand } from '../../../../shared/profile-demand';
import { SessionLifecycleService } from './session-lifecycle.service';
import { AppDataLifetime } from './app-data-lifetime.service';
import { prepareTestSessionCache } from './session/session-cache.test-helper';
import type { SessionCacheDescriptor } from './session/session-identity';
import { LocalCacheCorruptionError, LocalCacheUnavailableError, LocalCacheVersionMismatchError } from './client-storage.types';
import { BrowserClientStorage } from './browser-client-storage';

const self: AccountSelfProfile = {
  id: 42,
  account: 'alice',
  namespaceId: 0,
  profileRev: 7,
  isGroup: false,
  isDeleted: false,
};

const demand: ProfileDemand = {
  publisherNamespaceId: 0,
  lookup: 'ACCOUNT_PROFILE',
  target: {
    profileNamespaceId: 0,
    account: self.account,
    rev: self.profileRev,
  },
};

/** The rejection of an operation that is required to fail. */
async function rejection(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the operation to reject');
}

describe('existing account cache restoration', () => {
  let descriptor: SessionCacheDescriptor;
  let lifecycle: SessionLifecycleService;
  let storage: BrowserClientStorage;
  let writer: BrowserClientStorage;

  /** Make the versionless open of the seeded cache fail like a backend that cannot read it.
   *  The real request genuinely fails, because opening version 2 at version 1 is refused, so no
   *  connection leaks; the request then reports `reported` instead of its own error. */
  function failCacheOpen(reported?: DOMException) {
    const original = IDBFactory.prototype.open;
    return vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(function (
      this: IDBFactory,
      name,
      version,
    ) {
      if (name !== descriptor.indexedDbName || version !== undefined)
        return original.call(this, name, version);
      const request = original.call(this, name, 1);
      if (reported)
        Object.defineProperty(request, 'error', {
          get: () => reported,
          configurable: true,
        });
      return request;
    });
  }

  beforeEach(async () => {
    descriptor = await prepareTestSessionCache();
    await deleteDB(descriptor.indexedDbName);
    lifecycle = new SessionLifecycleService(new AppDataLifetime());
    storage = new BrowserClientStorage(() => null, lifecycle);
    storage.bindSessionCache(descriptor);
    writer = new BrowserClientStorage(() => null);
    writer.bindSessionCache(descriptor);
  });

  afterEach(async () => {
    await storage.close();
    await writer.close();
    storage.dispose();
    writer.dispose();
    await deleteDB(descriptor.indexedDbName);
    await deleteDB(`${descriptor.indexedDbName}-pending-sends`);
    await deleteDB(`${descriptor.indexedDbName}-download-history`);
  });

  async function seed() {
    await writer.openForUser('42');
    await writer.writeSelfProfile(self);
  }

  it('forces corrupt cache recovery before binding and removes ancillary caches', async () => {
    await seed();
    const db = await writer.db();
    await db.delete('accountState', 'account');
    await writer.close();
    const ancillaryNames = ['pending-sends', 'download-history'].map(
      (suffix) => `${descriptor.indexedDbName}-${suffix}`,
    );
    for (const name of ancillaryNames) {
      const cache = await openDB(name, 1, {
        upgrade(db) {
          db.createObjectStore('probe');
        },
      });
      await cache.put('probe', 'private cached data', 'probe');
      cache.close();
    }
    await expect(storage.openExistingForUser('42')).rejects.toBeInstanceOf(
      LocalCacheCorruptionError,
    );
    await storage.close();
    await storage.recreateSessionCache();
    expect(storage.numericUserId).toBeNull();
    expect(storage.ready()).toBe(false);
    const names = (await indexedDB.databases()).map((db) => db.name);
    expect(names).toContain(descriptor.indexedDbName);
    for (const name of ancillaryNames) expect(names).not.toContain(name);
    await storage.openExistingForUser('42');
    expect((await storage.readAccountState()).selfProfile).toBeNull();
    expect((await storage.readAccountState()).selfIdentity).toBeNull();
  });

  it.each(['missing-state', 'invalid-target', 'physical-version'] as const)(
    'rejects %s during strict restore without changing cached data',
    async (corruption) => {
      await seed();
      const db = await writer.db();
      const state = (await db.get('accountState', 'account'))!;
      if (corruption === 'missing-state')
        await db.delete('accountState', 'account');
      if (corruption === 'invalid-target')
        await db.put(
          'accountState',
          { ...state, stateFeedTarget: -1 },
          'account',
        );
      await writer.close();
      const damagedVersion =
        corruption === 'physical-version' ? db.version + 1 : db.version;
      const damaged = await openDB(descriptor.indexedDbName, damagedVersion);
      const before = await damaged.get('accountState', 'account');
      damaged.close();
      const expectedError =
        corruption === 'physical-version'
          ? LocalCacheVersionMismatchError
          : LocalCacheCorruptionError;

      const error = await rejection(() => storage.openExistingForUser('42'));
      expect(error).toBeInstanceOf(expectedError);
      // Structural damage is the one failure that may authorize recovery.
      expect(error).toBeInstanceOf(LocalCacheCorruptionError);
      expect(storage.numericUserId).toBeNull();
      expect(storage.ready()).toBe(false);
      const unchanged = await openDB(descriptor.indexedDbName);
      try {
        expect(unchanged.version).toBe(damagedVersion);
        expect(await unchanged.get('accountState', 'account')).toEqual(before);
      } finally {
        unchanged.close();
      }
    },
  );

  it('rejects unreadable account state without deleting it', async () => {
    await seed();
    const original = IDBObjectStore.prototype.get;
    const get = vi
      .spyOn(IDBObjectStore.prototype, 'get')
      .mockImplementation(function (this: IDBObjectStore, ...args) {
        if (this.name === 'accountState')
          throw new Error('account state read failed');
        return original.apply(this, args);
      });
    try {
      const error = await rejection(() => storage.openExistingForUser('42'));
      expect(error).toMatchObject({
        name: 'LocalCacheCorruptionError',
        message: `invalid local cache: ${descriptor.indexedDbName}`,
      });
      // A cache that fails validation is still reported as unavailable.
      expect(error).toBeInstanceOf(LocalCacheUnavailableError);
      expect(storage.ready()).toBe(false);
    } finally {
      get.mockRestore();
    }
    await storage.openExistingForUser('42');
    expect((await storage.readAccountState()).selfProfile).toEqual(self);
  });

  describe('local cache corruption classification', () => {
    /** Rejects with `message` and never claims the cache is corrupt. */
    async function plain(run: () => Promise<unknown>, message: string) {
      const error = await rejection(run);
      expect(error).toMatchObject({ message });
      expect(error).not.toBeInstanceOf(LocalCacheCorruptionError);
    }

    it('is one class covering version, schema and readability failures', () => {
      const mismatch = new LocalCacheVersionMismatchError('cache');
      const unreadable = new LocalCacheCorruptionError(
        'unreadable local cache: cache',
      );
      const absent = new LocalCacheUnavailableError(
        'missing local cache: cache',
      );
      for (const error of [mismatch, unreadable]) {
        expect(error).toBeInstanceOf(LocalCacheCorruptionError);
        expect(error).toBeInstanceOf(LocalCacheUnavailableError);
      }
      expect(absent).not.toBeInstanceOf(LocalCacheCorruptionError);
      expect(mismatch).toMatchObject({
        name: 'LocalCacheVersionMismatchError',
        message: 'local cache schema version mismatch: cache',
      });
      expect(unreadable.name).toBe('LocalCacheCorruptionError');
    });

    it('reports an absent cache as unavailable, never as corrupt', async () => {
      await plain(
        () => storage.openExistingForUser('42'),
        `missing local cache: ${descriptor.indexedDbName}`,
      );
      expect(storage.ready()).toBe(false);
    });

    it('reports unsupported enumeration as unavailable, never as corrupt', async () => {
      await seed();
      await writer.close();
      Object.defineProperty(indexedDB, 'databases', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      try {
        await plain(
          () => storage.openExistingForUser('42'),
          'IndexedDB database enumeration is unavailable',
        );
      } finally {
        Reflect.deleteProperty(indexedDB, 'databases');
      }
      await storage.openExistingForUser('42');
      expect((await storage.readAccountState()).selfProfile).toEqual(self);
    });

    it('reports a cache that vanished before a strict open as unavailable', async () => {
      await seed();
      await writer.close();
      const databases = indexedDB.databases.bind(indexedDB);
      const enumerate = vi
        .spyOn(indexedDB, 'databases')
        .mockImplementationOnce(async () => {
          const names = await databases();
          await deleteDB(descriptor.indexedDbName);
          return names;
        });
      try {
        const error = await rejection(() => storage.openExistingForUser('42'));
        expect(error).toMatchObject({
          name: 'LocalCacheUnavailableError',
          message: `unreadable local cache: ${descriptor.indexedDbName}`,
        });
        expect(error).not.toBeInstanceOf(LocalCacheCorruptionError);
        expect((await databases()).map((db) => db.name)).not.toContain(
          descriptor.indexedDbName,
        );
        expect(storage.ready()).toBe(false);
      } finally {
        enumerate.mockRestore();
      }
    });

    it('declares a backend that cannot read an existing cache corrupt', async () => {
      await seed();
      await writer.close();
      const backend = new DOMException(
        'Internal error opening backing store',
        'UnknownError',
      );
      const open = failCacheOpen(backend);
      try {
        const error = await rejection(() => storage.openExistingForUser('42'));
        expect(error).toMatchObject({
          name: 'LocalCacheCorruptionError',
          message: `unreadable local cache: ${descriptor.indexedDbName}`,
          cause: backend,
        });
        // A cache the backend cannot read is still reported as unavailable.
        expect(error).toBeInstanceOf(LocalCacheUnavailableError);
        expect(storage.ready()).toBe(false);
      } finally {
        open.mockRestore();
      }
      // Nothing was deleted: the same cache reads again once the backend recovers.
      await storage.openExistingForUser('42');
      expect((await storage.readAccountState()).selfProfile).toEqual(self);
    });

    it('keeps the backend failure itself as the cause', async () => {
      await seed();
      await writer.close();
      const open = failCacheOpen();
      try {
        const error = await rejection(() => storage.openExistingForUser('42'));
        expect(error).toBeInstanceOf(LocalCacheCorruptionError);
        expect(error).toMatchObject({ cause: { name: 'VersionError' } });
      } finally {
        open.mockRestore();
      }
    });

    it.each(['SecurityError', 'NotAllowedError', 'NotFoundError'])(
      'does not declare corruption when the open is refused with %s',
      async (name) => {
        await seed();
        await writer.close();
        const refused = new DOMException('The open was refused', name);
        const open = failCacheOpen(refused);
        try {
          const error = await rejection(() =>
            storage.openExistingForUser('42'),
          );
          expect(error).toMatchObject({
            name: 'LocalCacheUnavailableError',
            message: `unreadable local cache: ${descriptor.indexedDbName}`,
          });
          expect(error).not.toBeInstanceOf(LocalCacheCorruptionError);
          expect(error).not.toHaveProperty('cause');
        } finally {
          open.mockRestore();
        }
        await storage.openExistingForUser('42');
        expect((await storage.readAccountState()).selfProfile).toEqual(self);
      },
    );

    it('keeps lifecycle and worker transport failures out of the class', async () => {
      await seed();
      await writer.close();
      // No account is bound to this handle.
      await plain(() => storage.db(), 'account cache binding ended');

      // Another owner ends the cache lifetime while the strict open validates the schema.
      const original = IDBObjectStore.prototype.get;
      const get = vi
        .spyOn(IDBObjectStore.prototype, 'get')
        .mockImplementation(function (this: IDBObjectStore, ...args) {
          const request = original.apply(this, args);
          if (this.name === 'accountState') lifecycle.invalidateSession();
          return request;
        });
      try {
        await plain(
          () => storage.openExistingForUser('42'),
          'webdb: stale existing-cache open discarded',
        );
      } finally {
        get.mockRestore();
      }

      // The discarded open closed the handle, so ordinary admission stays shut.
      await plain(
        () => storage.readAccountState(),
        'account cache binding ended',
      );

      // An open handle without a database worker reports the transport, not damage.
      await storage.openExistingForUser('42');
      await plain(
        () => storage.resolveProfileDemand(demand),
        'database worker unavailable',
      );
    });
  });
});
