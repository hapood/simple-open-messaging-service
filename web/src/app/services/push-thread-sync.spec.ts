import { threadNotificationCopy } from './thread-notification-copy';
import { BrowserClientStorage } from './browser-client-storage';
import { prepareTestSessionCache } from './session/session-cache.test-helper';
import type { SessionCacheDescriptor } from './session/session-identity';
import { syncThreadFeed } from './thread-feed-sync';
import {
  projectNotificationTarget,
  syncPushThreads,
} from './push-thread-sync';
import type { Message } from './model';
import {
  attentionSnapshot,
  type ThreadFeedSnapshot,
} from '../../../../shared/thread-attention';
import { threadFeedSnapshot } from './thread-feed.test-helper';

describe('Push thread-feed synchronization', () => {
  let storage: BrowserClientStorage;
  let session: SessionCacheDescriptor;
  const committed = () => {};
  const userId = 9307;
  const copy = threadNotificationCopy('en');
  const preferences = { get: async <T>(): Promise<T | undefined> => undefined };
  function snapshot(feed = 1): ThreadFeedSnapshot {
    return {
      ...threadFeedSnapshot(7, {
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
      previews: [{
        seq: 7,
        createdAt: '2026-09-09T00:00:00Z',
        sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
        status: 'MODERATION_REMOVAL',
      }],
      notificationPreviews: [5, 6, 7].map((seq) => ({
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
    storage = new BrowserClientStorage();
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
      committed,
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
      committed,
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
    const stored = attentionSnapshot((await storage.getThreadStates())[0]);
    expect(stored?.previews.map((p) => p.seq)).toEqual([7]);
    expect(stored?.notificationPreviews.map((p) => p.seq)).toEqual([7]);
    const reconstruction = await projectNotificationTarget(
      storage,
      userId,
      { kind: 'thread', threadId: 7 },
      preferences,
      copy,
    );
    expect(reconstruction).toMatchObject({ count: 7, body: '7 unread' });
    request.mockClear();
    expect(
      await syncPushThreads(storage, userId, 1, request, preferences, copy, committed),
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
      committed,
    );
    await storage.close();
    storage = new BrowserClientStorage();
    storage.bindSessionCache(session);
    await storage.openExistingForUser(String(userId));
    const next = {
      ...snapshot(2),
      messageEndSeq: 8,
      unreadCount: 8,
      notificationPreviews: [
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
      committed,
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
      (await syncPushThreads(storage, userId, 2, repeated, preferences, copy, committed))
        .notifications,
    ).toEqual([]);
    expect(repeated).not.toHaveBeenCalled();
  });

  it('keeps a newer self reply out of live and restored notifications', async () => {
    const peer = {
      seq: 7,
      createdAt: '2026-09-09T00:00:00Z',
      sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
      status: 'LIVE' as const,
      presentation: { kind: 'text' as const, text: 'From peer' },
    };
    const reply = {
      ...peer,
      seq: 8,
      sender: { ...peer.sender, account: 'me' },
      presentation: { kind: 'text' as const, text: 'Self reply' },
    };
    const feed = {
      ...snapshot(),
      messageEndSeq: 8,
      author: { account: 'me', namespaceId: 0 },
      previews: [reply],
      notificationPreviews: [peer],
    };
    const sync = (state: ThreadFeedSnapshot) => syncPushThreads(
      storage, userId, state.threadFeedId, async () => page(state),
      preferences, copy, committed,
    );
    expect((await sync(feed)).notifications).toMatchObject([
      { body: 'From peer', silent: false },
    ]);
    expect((await storage.getThreads())[0]).toMatchObject({
      lastMessageSeq: 8,
      lastMessageStatus: 'LIVE',
      lastMessagePreview: reply.presentation,
    });
    const next = await sync({
      ...feed,
      threadFeedId: 2,
      messageEndSeq: 9,
      previews: [{ ...reply, seq: 9 }],
    });
    expect(next.notifications).toEqual([]);
    expect(await projectNotificationTarget(
      storage, userId, { kind: 'thread', threadId: 7 }, preferences, copy,
    )).toMatchObject({ body: 'From peer', silent: true });
  });

  it('silently replaces only a deleted peer preview at the same sequence', async () => {
    const peer = snapshot().notificationPreviews[0];
    const reply = {
      ...peer,
      seq: 7,
      sender: { ...peer.sender, account: 'me' },
      presentation: { kind: 'text' as const, text: 'My reply' },
    };
    const feed: ThreadFeedSnapshot = {
      ...snapshot(),
      author: { account: 'me', namespaceId: 0 },
      previews: [reply],
      notificationPreviews: [peer],
      unreadCount: 2,
    };
    const sync = async (state: ThreadFeedSnapshot) => {
      const result = await syncPushThreads(
        storage, userId, state.threadFeedId, async () => page(state),
        preferences, copy, committed,
      );
      expect(result.cursor).toBe(state.threadFeedId);
      return result.notifications;
    };
    const restore = () => projectNotificationTarget(
      storage, userId, { kind: 'thread', threadId: 7 }, preferences, copy,
    );
    expect(await sync(feed)).toMatchObject([{ body: '5', silent: false }]);
    const original = await restore();
    // An unrelated tomb advances the feed without changing either selection.
    expect(await sync({ ...feed, threadFeedId: 2 })).toEqual([]);
    expect(await restore()).toEqual(original);
    const selfDeleted: ThreadFeedSnapshot = {
      ...feed,
      threadFeedId: 3,
      previews: [{ ...reply, status: 'USER_RETRACTION', presentation: undefined }],
    };
    expect(await sync(selfDeleted)).toEqual([]);
    expect(await restore()).toEqual(original);
    expect((await storage.getThreads())[0].lastMessageStatus).toBe('USER_RETRACTION');
    const peerDeleted: ThreadFeedSnapshot = {
      ...selfDeleted,
      threadFeedId: 4,
      notificationPreviews: [
        { ...peer, status: 'MODERATION_REMOVAL', presentation: undefined },
      ],
    };
    expect(await sync(peerDeleted)).toMatchObject([
      { body: '2 unread', count: 2, silent: true },
    ]);
    expect(await restore()).toMatchObject({ body: '2 unread', silent: true });
    expect((await storage.getThreadStates())[0]).toMatchObject({
      previews: [{ seq: 7, status: 'USER_RETRACTION' }],
      notificationPreviews: [{ seq: 5, status: 'MODERATION_REMOVAL' }],
    });
    expect(await sync({ ...peerDeleted, threadFeedId: 5, unreadCount: 0 }))
      .toMatchObject([{ count: 0, silent: true }]);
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
      committed,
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
      committed,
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
      committed,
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
      committed,
    );
    const syncing = await syncPushThreads(
      storage,
      userId,
      2,
      async () => page({ ...snapshot(2), unreadCount: -1 }),
      preferences,
      copy,
      committed,
    );
    expect(syncing.notifications).toEqual([]);
    const complete = await syncPushThreads(
      storage,
      userId,
      3,
      async () => page(snapshot(3)),
      preferences,
      copy,
      committed,
    );
    expect(complete.notifications[0]).toMatchObject({
      count: 7,
      silent: true,
    });
    const intermediate = await syncPushThreads(
      storage,
      userId,
      4,
      async () => page({ ...snapshot(4), unreadCount: 8 }),
      preferences,
      copy,
      committed,
    );
    expect(intermediate.notifications).toEqual([]);
    const zero = await syncPushThreads(
      storage,
      userId,
      5,
      async () => page({ ...snapshot(5), unreadCount: 0 }),
      preferences,
      copy,
      committed,
    );
    expect(zero.notifications[0]).toMatchObject({ count: 0, silent: true });
  });

  it('alerts a new incoming thread but silently reconstructs the same bootstrap state', async () => {
    const incoming = {
      ...snapshot(1),
      notificationPreviews: [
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
      committed,
    );
    expect(live.notifications[0]).toMatchObject({
      body: 'New conversation',
      silent: false,
    });
    const restored = await projectNotificationTarget(
      storage,
      userId,
      { kind: 'thread', threadId: 7 },
      preferences,
      copy,
    );
    expect(restored).toMatchObject({
      body: 'New conversation',
      silent: true,
    });
  });

  it('never alerts a recovered tail even when completion changes its preview', async () => {
    const tail = {
      ...snapshot(2),
      messageEndSeq: 8,
      unreadCount: 8,
      notificationPreviews: [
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
      committed,
    );
    expect(bootstrap.notifications[0]).toMatchObject({
      silent: true,
    });
    const completion = await syncPushThreads(
      storage,
      userId,
      2,
      async () => page(tail),
      preferences,
      copy,
      committed,
    );
    expect(completion.notifications[0]).toMatchObject({
      body: 'Recovered',
      count: 8,
      silent: true,
    });
  });

  it('does not notify when ordinary synchronization already consumed the target', async () => {
    await syncThreadFeed(storage, 1, async () => page(), committed);
    const request = vi.fn();
    expect(
      await syncPushThreads(storage, userId, 1, request, preferences, copy, committed),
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
        committed,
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
        committed,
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
      committed,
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
