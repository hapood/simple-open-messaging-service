import { TestBed } from '@angular/core/testing';
import { BrowserFeedCompletions } from './browser-feed-completions.service';
import { ClientStorage } from './client-storage';
import { SessionLifecycleService } from './session-lifecycle.service';
import { AppDataLifetime } from './app-data-lifetime.service';
import { ConversationFeedCompletions } from './conversation/feed-completions.service';
import { createSessionCacheDescriptor } from './session/session-identity';
import { SOMS_NOTIF_MSG, type SwNotifMessage } from './sw-notif-protocol';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { createGroupConversation } from './model';
import { BrowserClientStorage } from './browser-client-storage';
import { BrowserPreferenceStorage } from './preference-storage';
import type { Request } from './state-feed-db.worker';
import { syncPushThreads } from './push-thread-sync';
import { threadNotificationCopy } from './thread-notification-copy';

function page(scannedThrough: string, hasMore: boolean) {
  return {
    code: 0,
    data: {
      account: 'room',
      items: [],
      scannedThrough,
      groupMetaFeedEndId: '3',
      hasMore,
    },
  };
}

describe('database worker Group Meta completion', () => {
  let receive: (event: MessageEvent<Request>) => void;
  const post = vi.fn();
  const fetch = vi.fn();
  let apply: ReturnType<typeof vi.spyOn>;
  let pendingMeta: number[];

  beforeAll(async () => {
    vi.stubGlobal('postMessage', post);
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal(
      'addEventListener',
      vi.fn((type, listener) => {
        if (type === 'message') receive = listener;
      }),
    );
    await import('./state-feed-db.worker');
  });

  beforeEach(() => {
    post.mockClear();
    fetch.mockReset();
    pendingMeta = [];
    const thread = createGroupConversation({
      threadId: 12,
      account: 'room',
      publisherNamespaceId: 7,
      profileRev: 1,
    });
    vi.spyOn(BrowserPreferenceStorage.prototype, 'get').mockResolvedValue(undefined);
    vi.spyOn(BrowserClientStorage.prototype, 'openForUser').mockResolvedValue(null);
    vi.spyOn(BrowserClientStorage.prototype, 'close').mockResolvedValue(undefined);
    vi.spyOn(BrowserClientStorage.prototype, 'getThreads').mockImplementation(
      async () => [structuredClone(thread)],
    );
    vi.spyOn(BrowserClientStorage.prototype, 'getThreadStates').mockResolvedValue([]);
    vi.spyOn(
      BrowserClientStorage.prototype,
      'getThreadResourceHeads',
    ).mockResolvedValue([
      {
        threadId: 12,
        tombstoneEndSeq: 0,
        groupMetaFeedEndId: '3',
      },
    ]);
    vi.spyOn(
      BrowserClientStorage.prototype,
      'getPendingThreadResourceWork',
    ).mockImplementation(async () => ({
      tombThreadIds: [],
      metaThreadIds: pendingMeta,
    }));
    vi.spyOn(
      BrowserClientStorage.prototype,
      'beginGroupMetaRecovery',
    ).mockImplementation(async (_id, through) => {
      thread.meta.groupMetaFeedId = '0';
      thread.meta.recoveryThrough = through;
    });
    vi.spyOn(BrowserClientStorage.prototype, 'readAccountState').mockResolvedValue({
      selfProfile: null,
      selfIdentity: null,
      composerDrafts: [],
      threadFeedCursor: 0,
      stateFeedId: null,
      stateFeedTarget: 0,
      stateFeedFullThrough: null,
      profileNamespaceChangeEndId: null,
      intentRequestEndId: null,
      intentRequestReadId: null,
      intentRequestOptimisticReadId: null,
    });
    vi.spyOn(BrowserClientStorage.prototype, 'withThreadFeedLock').mockImplementation(
      async (run) => run(),
    );
    apply = vi
      .spyOn(BrowserClientStorage.prototype, 'applyGroupMetaPage')
      .mockImplementation(async ({ page }) => {
        thread.meta.groupMetaFeedId = page.scannedThrough;
        thread.meta.recoveryThrough = page.hasMore ? '3' : null;
        return {
          threadId: 12,
          memberCount: 0,
          groupMetaFeedId: page.scannedThrough,
          announcementFeedId: null,
          announcementText: null,
          announcementCreatedAt: null,
          announcementOriginCreatedAt: null,
          groupMetaRecoveryThrough: thread.meta.recoveryThrough,
        };
      });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function schedule(id: number) {
    receive(new MessageEvent<Request>('message', {
      data: { id, type: 'schedule-pending-resources', userId: '42' },
    }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith({ id, ok: true }));
  }

  it('posts explicit notification completion for an empty HELLO feed wake', async () => {
    const completed = vi.fn();
    const storage = new BrowserClientStorage(() => null);
    try {
      const result = await syncPushThreads(
        storage, 42, 0, fetch, new BrowserPreferenceStorage(),
        threadNotificationCopy('en'), completed,
      );
      expect(result).toEqual({
        states: [], cursor: 0, userId: 42, consumed: false, notifications: [],
      });
      expect(completed).toHaveBeenCalledExactlyOnceWith(0);
      expect(fetch).not.toHaveBeenCalled();
      const account = await storage.readAccountState();
      vi.spyOn(storage, 'readAccountState').mockResolvedValue({
        ...account, threadFeedCursor: 8,
      });
      completed.mockClear();
      const consumed = await syncPushThreads(
        storage, 42, 5, fetch, new BrowserPreferenceStorage(),
        threadNotificationCopy('en'), completed,
      );
      expect(consumed).toEqual({
        states: [], cursor: 8, userId: 42, consumed: false, notifications: [],
      });
      expect(completed).toHaveBeenCalledExactlyOnceWith(8);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      storage.dispose();
    }
  });

  it('schedules resources from session-fenced executor completion messages, not database broadcasts', async () => {
    const sessions = new SessionLifecycleService(new AppDataLifetime());
    const cache = createSessionCacheDescriptor();
    sessions.publishIdentity(cache.id);
    const storage = new BrowserClientStorage(() => null);
    const scheduleResources = vi.spyOn(storage, 'schedulePendingResources').mockResolvedValue();
    const deliver = vi.fn<(commit: { userId: number; feedId: number }) => void>();
    TestBed.configureTestingModule({ providers: [
      { provide: SessionLifecycleService, useValue: sessions },
      { provide: ClientStorage, useValue: storage },
      { provide: ConversationFeedCompletions, useValue: { deliver } },
    ] });
    try {
      TestBed.inject(BrowserFeedCompletions);
      const send = (loginSessionId: string) => navigator.serviceWorker.dispatchEvent(
        new MessageEvent<SwNotifMessage>('message', { data: {
          type: SOMS_NOTIF_MSG.THREAD_COMMITTED, loginSessionId, userId: 42, feedId: 0,
        } }),
      );
      send('stale-session');
      expect(scheduleResources).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
      send(cache.id);
      expect(scheduleResources).toHaveBeenCalledOnce();
      expect(deliver).toHaveBeenCalledExactlyOnceWith({ userId: 42, feedId: 0 });
      scheduleResources.mockClear();
      deliver.mockClear();
      deliver.mockImplementationOnce(() => sessions.abortSessionWork());
      send(cache.id);
      expect(deliver).toHaveBeenCalledOnce();
      expect(scheduleResources).not.toHaveBeenCalled();
      deliver.mockClear();
      send(cache.id);
      expect(deliver).not.toHaveBeenCalled();
      expect(scheduleResources).not.toHaveBeenCalled();
      TestBed.resetTestingModule();
      sessions.invalidateSession();
      sessions.publishIdentity(cache.id);
      send(cache.id);
      expect(deliver).not.toHaveBeenCalled();
      expect(scheduleResources).not.toHaveBeenCalled();
    } finally {
      TestBed.resetTestingModule();
      storage.dispose();
    }
  });

  it('schedules pending resource heads and publishes committed facts without member profile requests', async () => {
    pendingMeta = [12];
    fetch.mockResolvedValue(Response.json(page('3', false)));
    await schedule(1);
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'group-meta-committed',
          userId: 42,
          threadIds: [12],
          patches: [expect.objectContaining({ groupMetaFeedId: '3' })],
        }),
      ),
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0][0])).toContain('/user/group-meta?');
    expect(apply).toHaveBeenCalledOnce();
  });

  it('publishes each committed page before scheduling the next one', async () => {
    pendingMeta = [12];
    fetch
      .mockResolvedValueOnce(Response.json(page('1', true)))
      .mockImplementationOnce(async () => {
        expect(post).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'group-meta-committed',
            patches: [
              expect.objectContaining({
                groupMetaFeedId: '1',
                groupMetaRecoveryThrough: '3',
              }),
            ],
          }),
        );
        return Response.json(page('3', false));
      });
    await schedule(2);
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'group-meta-committed',
        patches: [expect.objectContaining({ groupMetaFeedId: '3' })],
      }),
    ));
    expect(apply).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(console.warn).not.toHaveBeenCalled();
  });
});
