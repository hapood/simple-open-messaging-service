import { threadNotificationCopy } from './thread-notification-copy';
import { BrowserClientStorage } from './browser-client-storage';
import { prepareTestSessionCache } from './session/session-cache.test-helper';
import type { SessionCacheDescriptor } from './session/session-identity';
import { SessionLifecycleService } from './session-lifecycle.service';
import { syncThreadFeed } from './thread-feed-sync';
import {
  projectNotificationReconstruction,
  syncPushThreads,
} from './push-thread-sync';
import type { Message } from './model';
import {
  attentionSnapshot,
  type ThreadFeedSnapshot,
} from '../../../../shared/thread-attention';
import { threadStructure } from './thread-feed.test-helper';

describe('Push thread-feed synchronization', () => {
  let storage: BrowserClientStorage;
  let session: SessionCacheDescriptor;
  const userId = 9307;
  const copy = threadNotificationCopy('en');
  const preferences = { get: async <T>(): Promise<T | undefined> => undefined };
  function snapshot(feed = 1): ThreadFeedSnapshot {
    return {
      ...threadStructure(7, {
        profileAccount: 'peer',
        publisherNamespaceId: 0,
        profileRev: 0,
      }),
      threadId: 7,
      threadFeedId: feed,
      messageEndSeq: 7,
      author: { account: 'peer', namespaceId: 0 },
      alias: null,
      profileRev: 0,
      joinRequestEndFeedId: 0,
      joinRequestReadFeedId: -1,
      groupInviteEndFeedId: 0,
      announcementReadFeedId: 0,
      lastReadSeq: 0,
      unreadCount: 7,
      previews: [5, 6, 7].map((seq) => ({
        seq,
        createdAt: '2026-09-09T00:00:00Z',
        sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
        presentation: { kind: 'text' as const, text: String(seq) },
        status:
          seq === 7
            ? 'MODERATION_REMOVAL'
            : seq === 6
              ? 'USER_RETRACTION'
              : 'LIVE',
      })),
    };
  }
  const page = (
    state = snapshot(),
    through = state.threadFeedId,
    head = through,
  ) => ({
    code: 0,
    data: {
      items: [state],
      scannedThrough: state.threadFeedId,
      through,
      threadFeedEndId: head,
      hasMore: state.threadFeedId < through,
    },
  });
  beforeEach(async () => {
    storage = new BrowserClientStorage(() => null, new SessionLifecycleService());
    session = await prepareTestSessionCache();
    storage.bindSessionCache(session);
    await storage.openForUser(String(userId));
    await storage.writeSelfProfile({
      id: userId,
      account: 'me',
      isGroup: false,
      namespaceId: 0,
      profileRev: 1,
      isDeleted: false,
    });
  });
  afterEach(async () => {
    await storage.closeAndDelete(String(userId));
  });

  it('does not invent a counterpart when the local conversation was removed', async () => {
    vi.spyOn(storage, 'getThreads').mockResolvedValue([]);
    const result = await syncPushThreads(
      storage,
      userId,
      1,
      async () => page(),
      preferences,
      copy,
    );
    expect(result.cursor).toBe(1);
    expect(result.notifications).toEqual([]);
  });

  it('requests one selected preview, keeps one in the database, and never repeats a consumed target', async () => {
    const request = vi.fn().mockResolvedValue(page());
    const result = await syncPushThreads(
      storage,
      userId,
      1,
      request,
      preferences,
      copy,
    );
    expect(result.error).toBeUndefined();
    expect(request).toHaveBeenCalledWith({
      after: 0,
      through: 1,
      take: 100,
      previewCount: 1,
    });
    expect(result.states[0].threadFeedId).toBe(1);
    expect(result.notifications[0]).toMatchObject({
      count: 7,
      body: '7 unread',
    });
    expect(
      attentionSnapshot((await storage.getThreadStates())[0])?.previews?.map(
        (p) => p.seq,
      ),
    ).toEqual([7]);
    const reconstruction = await projectNotificationReconstruction(
      storage,
      userId,
      preferences,
      copy,
      await storage.getThreadStates(),
    );
    expect(reconstruction[0]).toMatchObject({ count: 7, body: '7 unread' });
    request.mockClear();
    expect(
      await syncPushThreads(storage, userId, 1, request, preferences, copy),
    ).toMatchObject({ consumed: false, notifications: [] });
    expect(request).not.toHaveBeenCalled();
  });

  it('continues after a service-worker push when the page worker starts', async () => {
    await syncPushThreads(
      storage,
      userId,
      1,
      async () => page(),
      preferences,
      copy,
    );
    await storage.close();
    storage = new BrowserClientStorage(() => null, new SessionLifecycleService());
    storage.bindSessionCache(session);
    await storage.openExistingForUser(String(userId));
    const next = {
      ...snapshot(2),
      messageEndSeq: 8,
      unreadCount: 8,
      previews: [
        {
          seq: 8,
          createdAt: '2026-09-09T00:00:00Z',
          sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
          status: 'LIVE' as const,
          presentation: { kind: 'text' as const, text: 'next' },
        },
      ],
    };
    const request = vi.fn().mockResolvedValue(page(next));
    const result = await syncPushThreads(
      storage,
      userId,
      2,
      request,
      preferences,
      copy,
    );
    expect(request).toHaveBeenCalledWith({
      after: 1,
      through: 2,
      take: 100,
      previewCount: 1,
    });
    expect(result.notifications).toHaveLength(1);
    expect(result.notifications[0].body).toBe('next');
    const repeated = vi.fn();
    expect(
      (await syncPushThreads(storage, userId, 2, repeated, preferences, copy))
        .notifications,
    ).toEqual([]);
    expect(repeated).not.toHaveBeenCalled();
  });

  it('uses the delivered alias for offline notifications and does not notify for alias-only changes', async () => {
    const request = vi
      .fn()
      .mockResolvedValue(page({ ...snapshot(), alias: 'Offline label' }));
    const first = await syncPushThreads(
      storage,
      userId,
      1,
      request,
      preferences,
      copy,
    );
    expect(first.notifications[0].title).toBe('Offline label');
    request.mockResolvedValue(page({ ...snapshot(2), alias: null }));
    const cleared = await syncPushThreads(
      storage,
      userId,
      2,
      request,
      preferences,
      copy,
    );
    expect(cleared.cursor).toBe(2);
    expect(cleared.notifications).toEqual([]);
    expect((await storage.getThreads())[0].alias).toBeNull();
  });

  it('retains server count despite local reads and deletion markers', async () => {
    const message: Message = {
      profileNamespaceId: 1,
      publisherNamespaceId: 0,
      originSeq: 1,
      threadId: 7,
      namespaceId: 0,
      seq: 1,
      creator: { account: 'peer', namespaceId: 1 },
      profileRev: 1,
      createdAt: 0,
      updatedAt: 0,
      contentType: 'PURE_TEXT',
      content: 'message',
      isDeleted: false,
      localState: 'READY',
    };
    await storage.mergeThreadStates([
      {
        ...snapshot(1),
        messageEndSeq: 2,
        author: { account: 'me', namespaceId: 0 },
        unreadCount: 2,
      },
    ]);
    await storage.putCachedMessages([
      message,
      {
        ...message,
        seq: 2,
        creator: { account: 'me', namespaceId: 0 },
      },
    ]);
    await storage.applyDeletedMessages(
      7,
      [
        {
          threadId: 7,
          messageSeq: 1,
          deletionSeq: 1,
          type: 'USER_RETRACTION',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      1,
    );
    await storage.advanceThreadRead(7, 2);
    const result = await syncPushThreads(
      storage,
      userId,
      2,
      async () => page(snapshot(2)),
      preferences,
      copy,
    );
    expect(result.error).toBeUndefined();
    expect(result.states).toHaveLength(1);
    expect(result.notifications).toEqual([]);
    expect((await storage.getThreadStates())[0]).toMatchObject({
      localReadSeq: 2,
      unreadCount: 7,
      lastReadSeq: 0,
    });
  });

  it('silently reconciles completeness and clears zero without notifying each count change', async () => {
    await syncPushThreads(
      storage,
      userId,
      1,
      async () => page(),
      preferences,
      copy,
    );
    const syncing = await syncPushThreads(
      storage,
      userId,
      2,
      async () => page({ ...snapshot(2), unreadCount: -1 }),
      preferences,
      copy,
    );
    expect(syncing.notifications).toEqual([]);
    const complete = await syncPushThreads(
      storage,
      userId,
      3,
      async () => page(snapshot(3)),
      preferences,
      copy,
    );
    expect(complete.notifications[0]).toMatchObject({
      count: 7,
      silent: true,
      updateExistingOnly: true,
    });
    const intermediate = await syncPushThreads(
      storage,
      userId,
      4,
      async () => page({ ...snapshot(4), unreadCount: 8 }),
      preferences,
      copy,
    );
    expect(intermediate.notifications).toEqual([]);
    const zero = await syncPushThreads(
      storage,
      userId,
      5,
      async () => page({ ...snapshot(5), unreadCount: 0 }),
      preferences,
      copy,
    );
    expect(zero.notifications[0]).toMatchObject({ count: 0, silent: true });
  });

  it('alerts a new incoming thread but silently reconstructs the same bootstrap state', async () => {
    const incoming = {
      ...snapshot(1),
      previews: [
        {
          seq: 7,
          createdAt: '2026-09-09T00:00:00Z',
          sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
          status: 'LIVE' as const,
          presentation: { kind: 'text' as const, text: 'New conversation' },
        },
      ],
    };
    const live = await syncPushThreads(
      storage,
      userId,
      1,
      async () => page(incoming),
      preferences,
      copy,
    );
    expect(live.notifications[0]).toMatchObject({
      body: 'New conversation',
      silent: false,
      updateExistingOnly: false,
    });
    const restored = await projectNotificationReconstruction(
      storage,
      userId,
      preferences,
      copy,
      await storage.getThreadStates(),
    );
    expect(restored[0]).toMatchObject({
      body: 'New conversation',
      silent: true,
      updateExistingOnly: true,
    });
  });

  it('never alerts a recovered tail even when completion changes its preview', async () => {
    const tail = {
      ...snapshot(2),
      messageEndSeq: 8,
      unreadCount: 8,
      previews: [
        {
          seq: 8,
          createdAt: '2026-09-09T00:00:00Z',
          sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
          status: 'LIVE' as const,
          presentation: { kind: 'text' as const, text: 'Recovered' },
        },
      ],
    };
    const bootstrap = await syncPushThreads(
      storage,
      userId,
      1,
      async () => page({ ...snapshot(1), unreadCount: -1 }),
      preferences,
      copy,
    );
    expect(bootstrap.notifications[0]).toMatchObject({
      silent: true,
      updateExistingOnly: true,
    });
    const completion = await syncPushThreads(
      storage,
      userId,
      2,
      async () => page(tail),
      preferences,
      copy,
    );
    expect(completion.notifications[0]).toMatchObject({
      body: 'Recovered',
      count: 8,
      silent: true,
      updateExistingOnly: true,
    });
  });

  it('does not notify when ordinary synchronization already consumed the target', async () => {
    await syncThreadFeed(storage, 1, async () => page());
    const request = vi.fn();
    expect(
      await syncPushThreads(storage, userId, 1, request, preferences, copy),
    ).toMatchObject({ consumed: false, notifications: [] });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    {
      messageEndSeq: 7,
      author: undefined,
      error: 'Nonzero message head requires an author',
    },
    {
      messageEndSeq: 0,
      author: { account: 'peer', namespaceId: 0 },
      error: 'Zero message head must omit author',
    },
  ])(
    'rejects an invalid author/head pair without consuming the notification target: $error',
    async ({ messageEndSeq, author, error }) => {
      const invalid = { ...snapshot(), messageEndSeq, author };
      const result = await syncPushThreads(
        storage,
        userId,
        1,
        async () => page(invalid),
        preferences,
        copy,
      );
      expect(result).toMatchObject({
        error,
        cursor: 0,
        consumed: false,
        states: [],
        notifications: [],
      });
      expect((await storage.readAccountState()).threadFeedCursor).toBeNull();
      expect(await storage.getThreadStates()).toEqual([]);

      const recovered = await syncPushThreads(
        storage,
        userId,
        1,
        async () => page(),
        preferences,
        copy,
      );
      expect(recovered.error).toBeUndefined();
      expect(recovered.cursor).toBe(1);
      expect(recovered.notifications).toHaveLength(1);
    },
  );

  it('delivers committed pages after a later page fails without retrying', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(page(snapshot(), 2))
      .mockRejectedValueOnce(new Error('offline'));
    const result = await syncPushThreads(
      storage,
      userId,
      2,
      request,
      preferences,
      copy,
    );
    expect(result).toMatchObject({
      cursor: 1,
      consumed: true,
      error: 'offline',
    });
    expect(result.notifications).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
