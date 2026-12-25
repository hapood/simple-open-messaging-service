import { BrowserClientStorage } from './browser-client-storage';
import { AccountCacheEndedError } from './client-storage.types';
import { prepareTestSessionCache } from './session/session-cache.test-helper';
import { threadFeedSnapshot } from './thread-feed.test-helper';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('BrowserClientStorage terminal lifetime', () => {
  let storage: BrowserClientStorage;
  let lifetime: AbortController;
  const userId = '9142';

  beforeEach(async () => {
    storage = new BrowserClientStorage();
    lifetime = new AbortController();
    storage.bindAppDataLifetime(lifetime.signal);
    storage.bindSessionCache(await prepareTestSessionCache());
    await storage.openForUser(userId);
    await storage.mergeThreadStates([
      threadFeedSnapshot(7, {
        publisherNamespaceId: 0,
        profileAccount: 'peer',
        profileRev: 0,
      }),
    ], 1);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await storage.closeAndDelete(userId);
  });

  it('closes admission and handles without waiting for renderer continuations', async () => {
    const entered = deferred<void>();
    const handle = await storage.db();
    const delayed = deferred<typeof handle>();
    vi.spyOn(storage, 'db').mockImplementationOnce(() => {
      entered.resolve();
      return delayed.promise;
    });
    const closeHandle = vi.spyOn(handle, 'close');
    const pending = storage.projectThreadAttention(7, { account: 'self', namespaceId: 0 });
    const rejected = expect(pending).rejects.toThrow();
    await entered.promise;
    lifetime.abort();
    await storage.close();
    expect(closeHandle).toHaveBeenCalledOnce();
    delayed.resolve(handle);
    await rejected;
    expect(storage.ready()).toBe(false);
  });

  it('rejects new business work and raw acquisition after termination', async () => {
    lifetime.abort();
    for (const operation of [
      () => storage.getThreads(),
      () => storage.countCachedMessages(),
      () => storage.db(),
      () => storage.openForUser(userId),
      () => storage.openExistingForUser(userId),
      () => storage.clearPendingSends(),
      () => storage.getProfileAvatarBlob('invalid'),
      () => storage.putCachedMessages([]),
      () => storage.readQuoteTarget(42, { kind: 'local', seq: 1 }),
    ]) {
      await expect(operation()).rejects.toBeInstanceOf(AccountCacheEndedError);
    }
    expect(storage).not.toHaveProperty('createThreadFeedPort');
  });

  it('does not start a queued feed-lock callback after termination', async () => {
    const acquired = deferred<void>();
    const release = deferred<void>();
    const holding = navigator.locks.request(`soms-thread-feed-${userId}`, async () => {
      acquired.resolve();
      await release.promise;
    });
    await acquired.promise;
    const work = vi.fn(async () => storage.getThreads());
    const queued = storage.withThreadFeedLock(work);
    const rejected = expect(queued).rejects.toThrow();
    lifetime.abort();
    await storage.close();
    release.resolve();
    await holding;
    await rejected;
    expect(work).not.toHaveBeenCalled();
  });

  it('cancels a queued message commit before it writes', async () => {
    const acquired = deferred<void>();
    const release = deferred<void>();
    const holding = navigator.locks.request(`soms-message-commit-${userId}-7`, async () => {
      acquired.resolve();
      await release.promise;
    });
    await acquired.promise;
    const handle = await storage.db();
    const before = await handle.get('threadResourceSync', 7);
    const rejected = expect(storage.commitMessagePage({ threadId: 7, scan: { left: 0, right: 1 }, messages: [], gaps: [], messageEndSeq: 123 })).rejects.toThrow();
    lifetime.abort();
    await rejected;
    release.resolve();
    await holding;
    expect(await handle.get('threadResourceSync', 7)).toEqual(before);
  });

  it.each(['close', 'recreate'] as const)(
    'does not wait for namespace HTTP during %s and rejects its obsolete result',
    async (maintenance) => {
      const entered = deferred<void>();
      const response = deferred<Response>();
      vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
        entered.resolve();
        return response.promise;
      });
      const rejected = expect(storage.pullProfileNamespaceChanges()).rejects.toThrow();
      await entered.promise;
      if (maintenance === 'close') {
        await storage.close();
        await storage.openForUser(userId);
      } else {
        await storage.recreateForUser(userId);
      }
      response.resolve(new Response(JSON.stringify({
        code: 0,
        data: { items: [], scannedThrough: 99, endId: 99, hasMore: false },
      })));
      await rejected;
      expect((await storage.readAccountState()).profileNamespaceChangeEndId).not.toBe(99);
    },
  );

  it.each(['openForUser', 'openExistingForUser', 'initializeSessionCache'] as const)(
    'rejects a late %s after termination without publishing readiness',
    async (method) => {
      await storage.close();
      const open = indexedDB.open.bind(indexedDB);
      vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
        const request = open(name, version);
        request.addEventListener('success', () => lifetime.abort(), { once: true });
        return request;
      });
      await expect(method === 'initializeSessionCache'
        ? storage.initializeSessionCache()
        : storage[method](userId)).rejects.toThrow();
      await storage.close();
      expect(storage.ready()).toBe(false);
    },
  );

  it('allows explicit cleanup without reopening terminal admission', async () => {
    lifetime.abort();
    await storage.recreateMessageCache();
    await expect(storage.recreateForUser(userId)).resolves.toBeNull();
    await storage.closeAndDelete(userId);
    await storage.recreateSessionCache();
    await storage.close();
    expect(storage.ready()).toBe(false);
    await expect(storage.getThreads()).rejects.toBeInstanceOf(AccountCacheEndedError);
  });
});
