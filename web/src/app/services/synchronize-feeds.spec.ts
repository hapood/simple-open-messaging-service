import { BrowserAppStateStorage } from './browser-app-state-storage';
import { BrowserClientStorage } from './browser-client-storage';
import { createSessionCacheDescriptor } from './session/session-identity';
import { SessionStore } from './session/session-store';
import { resetTestAppState } from './session/session-store.test-helper';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';
import { synchronizeFeeds } from './synchronize-feeds';

it('commits foreground thread pages without reading notification snapshots', async () => {
  const userId = 9453;
  const cache = createSessionCacheDescriptor();
  const storage = new BrowserClientStorage();
  const sessions = new SessionStore(new BrowserAppStateStorage());
  await resetTestAppState();
  try {
    await sessions.initialize();
    await sessions.configure({ primary: location.origin });
    await sessions.activate(cache.id, {
      userId,
      account: 'me',
      namespaceId: 0,
    });
    await sessions.bindIdentity(cache.id, { userId, serverSessionId: 72 });
    storage.bindSessionCache(cache);
    await storage.openForUser(String(userId));
    const snapshots = vi.spyOn(
      BrowserClientStorage.prototype,
      'getThreadStates',
    );
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        code: 0,
        data: {
          items: [],
          through: 1,
          scannedThrough: 1,
          threadFeedEndId: 1,
          hasMore: false,
        },
      }),
    );
    const commit = vi.fn();
    const targets = [{ stream: 'thread', feedId: 1 }] as const;
    await synchronizeFeeds(targets, createSessionCacheDescriptor().id, commit);
    expect(request).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    await synchronizeFeeds(targets, cache.id, commit);
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type: SOMS_NOTIF_MSG.THREAD_COMMITTED,
      loginSessionId: cache.id,
      userId,
      feedId: 1,
    });
    expect(snapshots).not.toHaveBeenCalled();
    expect((await storage.readAccountState()).threadFeedCursor).toBe(1);
  } finally {
    vi.restoreAllMocks();
    await storage.closeAndDelete(String(userId));
    await resetTestAppState();
  }
});
