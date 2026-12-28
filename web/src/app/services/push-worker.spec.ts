/// <reference lib="webworker" />
import { threadNotificationCopy } from './thread-notification-copy';
import { installPushWorker } from '../../push/push-worker';
import { BrowserClientStorage } from './browser-client-storage';
import { BrowserPreferenceStorage } from './preference-storage';
import { projectNotificationTarget, syncPushThreads } from './push-thread-sync';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';
import { ACTIVE_PAGE_LOCK } from './active-page';
import { SessionStore } from './session/session-store';
import { resetTestAppState } from './session/session-store.test-helper';
import { createSessionCacheDescriptor } from './session/session-identity';
import { threadFeedSnapshot } from './thread-feed.test-helper';
import {
  readNotificationSince,
  resetNotificationSince,
} from './browser-notification-checkpoint';

describe('Push Service Worker entry', () => {
  const userId = 9407;
  const sessionId = 72;
  const preferences = new BrowserPreferenceStorage();
  let loginSessionId: ReturnType<typeof createSessionCacheDescriptor>['id'];
  let storage: BrowserClientStorage;
  let handlers: Map<string, (event: unknown) => void>;
  let show: ReturnType<typeof vi.fn>;
  let focus: ReturnType<typeof vi.fn>;
  let openWindow: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let post: ReturnType<typeof vi.fn>;
  let workerScope: ServiceWorkerGlobalScope;
  let visible: boolean;
  let windowFocused: boolean;

  beforeEach(async () => {
    await resetNotificationSince();
    storage = new BrowserClientStorage();
    await resetTestAppState();
    const cache = createSessionCacheDescriptor();
    loginSessionId = cache.id;
    const sessionStore = new SessionStore();
    await sessionStore.initialize();
    await sessionStore.configure({ primary: location.origin });
    await sessionStore.activate(cache.id, {
      userId,
      account: 'me',
      namespaceId: 0,
    });
    await sessionStore.bindIdentity(cache.id, {
      userId,
      serverSessionId: sessionId,
    });
    storage.bindSessionCache(cache);
    await storage.openForUser();
    await preferences.set('soms.lastUserId', userId);
    await preferences.set('push-registration:/api/v1', {
      sessionId,
      phase: 'prepared',
    });
    handlers = new Map();
    show = vi.fn().mockResolvedValue(undefined);
    focus = vi.fn().mockResolvedValue(undefined);
    openWindow = vi.fn().mockResolvedValue(undefined);
    post = vi.fn(consume);
    visible = false;
    windowFocused = true;
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            items: [
              {
                ...threadFeedSnapshot(7, {
                  publisherNamespaceId: 1,
                  profileAccount: 'peer',
                  profileRev: 1,
                }),
                threadFeedId: 1,
                messageEndSeq: 1,
                author: { account: 'peer', namespaceId: 1 },
                tombstoneEndSeq: 0,
                alias: 'peer@test',
                profileRev: 1,
                groupMetaFeedEndId: null,
                joinRequestEndFeedId: 0,
                joinRequestReadFeedId: -1,
                groupInviteEndFeedId: 0,
                lastReadSeq: 0,
                announcementReadFeedId: 0,
                unreadCount: 1,
                notificationPreviews: [
                  {
                    seq: 1,
                    createdAt: '2026-09-09T00:00:00Z',
                    sender: {
                      account: 'peer',
                      profileNamespaceId: 1,
                      profileRev: 1,
                    },
                    status: 'LIVE',
                    presentation: { kind: 'text', text: 'Hello' },
                  },
                ],
              },
            ],
            through: 1,
            scannedThrough: 1,
            threadFeedEndId: 1,
            hasMore: false,
          },
        }),
      ),
    );
    installPushWorker(
      (workerScope = {
        navigator: {
          language: 'en',
          locks: {
            request: async (_name: string, run: () => Promise<void>) => run(),
            query: async () => ({
              held: [{ name: ACTIVE_PAGE_LOCK, clientId: 'active-page' }],
              pending: [],
            }),
          },
        },
        registration: {
          showNotification: show,
          getNotifications: async () => [],
        },
        clients: {
          matchAll: async () => [
            {
              id: 'active-page',
              url: 'https://chat.test/',
              visibilityState: visible ? 'visible' : 'hidden',
              focused: windowFocused,
              postMessage: post,
              focus,
            },
          ],
          openWindow,
        },
        addEventListener: (type: string, handler: (event: unknown) => void) =>
          handlers.set(type, handler),
      } as unknown as ServiceWorkerGlobalScope),
    );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await storage.closeAndDelete();
    await preferences.remove('soms.lastUserId');
    await resetTestAppState();
  });
  async function dispatch(type: string, payload: Record<string, unknown>) {
    let pending: Promise<unknown> | undefined;
    handlers.get(type)!({
      ...payload,
      waitUntil: (work: Promise<unknown>) => {
        pending = work;
      },
    });
    await pending;
  }

  function consume(message: { type: string }, ports?: MessagePort[]) {
    if (message.type === SOMS_NOTIF_MSG.OPEN) ports![0].postMessage('consumed');
    if (message.type === SOMS_NOTIF_MSG.FOCUSED_THREAD)
      ports![0].postMessage({ loginSessionId, threadId: null });
  }
  const thread = { kind: 'thread', threadId: 7 } as const;
  const personal = { kind: 'friend-requests' } as const;
  const group = { kind: 'group-join-requests', threadId: 7 } as const;
  type Target = Parameters<typeof projectNotificationTarget>[1];
  function card(
    target: Target = thread,
    tag = 'soms-card-7',
    login: string = loginSessionId,
  ) {
    return {
      tag,
      data: {
        target,
        ...(target.kind === 'thread' && { latestSeq: 8 }),
        notificationId: tag,
        loginSessionId: login,
        sessionId,
      },
      close: vi.fn(),
    };
  }
  function sync(
    feedId = 1,
    stream: 'thread' | 'state' = 'thread',
    login: string = loginSessionId,
  ) {
    return dispatch('message', {
      data: {
        type: SOMS_NOTIF_MSG.SYNC,
        loginSessionId: login,
        targets: [{ stream, feedId }],
      },
    });
  }
  function changed(target: Target, login: string = loginSessionId) {
    return dispatch('message', {
      data: {
        type: SOMS_NOTIF_MSG.TARGET_CHANGED,
        loginSessionId: login,
        target,
      },
    });
  }
  function push(threadFeedEndId = 1) {
    return dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId }) },
    });
  }
  async function home(
    source: object = { id: 'active-page', type: 'window' },
    login: string = loginSessionId,
  ) {
    const port = { postMessage: vi.fn(), close: vi.fn() };
    await dispatch('message', {
      data: { type: SOMS_NOTIF_MSG.HOME_INITIALIZE, loginSessionId: login },
      source,
      ports: [port],
    });
    expect(port.close).toHaveBeenCalledOnce();
    return port.postMessage;
  }
  function expectOpen(
    destination: typeof post,
    notification: ReturnType<typeof card>,
  ) {
    const { sessionId: _server, ...intent } = notification.data;
    expect(destination).toHaveBeenCalledWith(
      { type: SOMS_NOTIF_MSG.OPEN, ...intent },
      [expect.anything()],
    );
  }
  it('drains request-only wakes via GET and independently advances the state checkpoint', async () => {
    await storage.applyStateFeedPage(
      [
        {
          feedId: 1,
          type: 'REQUEST_HEAD',
          body: {
            requestEndId: '90071992547409930',
            requestReadId: '90071992547409930',
          },
        },
      ],
      1,
    );
    fetchSpy.mockImplementation(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe(
          '/api/v1/user/state-feed?mode=delta&after=1&through=2&take=100',
        );
        expect(init?.method ?? 'GET').toBe('GET');
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              mode: 'delta',
              items: [
                {
                  feedId: 2,
                  type: 'REQUEST_HEAD',
                  body: {
                    requestEndId: '90071992547409931',
                    requestReadId: '90071992547409930',
                  },
                },
              ],
              scannedThrough: 2,
              stateFeedEndId: 2,
              hasMore: false,
            },
          }),
        );
      },
    );
    await dispatch('push', {
      data: { json: () => ({ type: 'REQUEST_ATTENTION', stateFeedEndId: 2 }) },
    });
    expect(show).toHaveBeenCalledWith(
      'New incoming requests',
      expect.objectContaining({
        data: expect.objectContaining({ target: { kind: 'friend-requests' } }),
        silent: false,
      }),
    );
    expect(await readNotificationSince('state')).toBe(2);
    expect(await readNotificationSince()).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not checkpoint or deliver a malformed historical request without a feed item type', async () => {
    fetchSpy.mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            mode: 'full',
            items: [
              { feedId: 1, body: { requestEndId: '99', requestReadId: '0' } },
            ],
            scannedThrough: 1,
            stateFeedEndId: 1,
            hasMore: false,
          },
        }),
      ),
    );
    await dispatch('push', {
      data: { json: () => ({ type: 'REQUEST_ATTENTION', stateFeedEndId: 1 }) },
    });
    expect(show).not.toHaveBeenCalled();
    expect(await readNotificationSince('state')).toBe(0);
  });

  it('does not replay already read historical requests on a full sync', async () => {
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: {
          mode: 'full',
          items: [
            {
              feedId: 1,
              type: 'REQUEST_HEAD',
              body: { requestEndId: '99', requestReadId: '99' },
            },
          ],
          scannedThrough: 1,
          stateFeedEndId: 1,
          hasMore: false,
        },
      }),
    );
    await sync(1, 'state');
    expect(await readNotificationSince('state')).toBe(1);
    expect(show).not.toHaveBeenCalled();
  });

  it('removes a personal card from the durable optimistic-read event', async () => {
    await storage.applyStateFeedPage(
      [
        {
          feedId: 1,
          type: 'REQUEST_HEAD',
          body: { requestEndId: '8', requestReadId: '0' },
        },
      ],
      1,
    );

    const existing = card(personal);
    workerScope.registration.getNotifications = vi
      .fn()
      .mockResolvedValue([existing]);
    const changes = vi.fn();
    const subscription = storage.notificationTargetChanges$.subscribe(changes);
    await storage.advanceIntentRequestRead('8');
    expect(changes).toHaveBeenCalledExactlyOnceWith({
      userId,
      target: personal,
    });
    await changed(changes.mock.calls[0][0].target);
    expect(existing.close).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
    subscription.unsubscribe();
  });
  it('delivers group requests with the chat open and clears the card on a durable local read', async () => {
    const original = await (await fetchSpy('/fixture')).json();
    const state = {
      ...original.data.items[0],
      type: 'GROUP',
      role: 'ADMIN',
      messageEndSeq: 0,
      author: undefined,
      unreadCount: 0,
      previews: [],
      notificationPreviews: [],
      joinRequestEndFeedId: 1,
      joinRequestReadFeedId: 0,
    };
    fetchSpy.mockResolvedValue(
      new Response(
        JSON.stringify({
          ...original,
          data: { ...original.data, items: [state] },
        }),
      ),
    );
    await dispatch('push', {
      data: { json: () => ({ type: 'REQUEST_ATTENTION', threadFeedEndId: 1 }) },
    });
    show.mockClear();
    visible = true;
    fetchSpy.mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            items: [{ ...state, threadFeedId: 2, joinRequestEndFeedId: 2 }],
            through: 2,
            scannedThrough: 2,
            threadFeedEndId: 2,
            hasMore: false,
          },
        }),
      ),
    );
    await dispatch('push', {
      data: { json: () => ({ type: 'REQUEST_ATTENTION', threadFeedEndId: 2 }) },
    });
    expect(show).toHaveBeenCalledWith(
      'peer@test',
      expect.objectContaining({
        data: expect.objectContaining({
          target: { kind: 'group-join-requests', threadId: 7 },
        }),
        silent: false,
      }),
    );

    const existing = card(group);
    workerScope.registration.getNotifications = vi
      .fn()
      .mockResolvedValue([existing]);
    await storage.mergeThreadStates(
      [
        {
          ...state,
          threadFeedId: 3,
          joinRequestEndFeedId: 2,
          joinRequestReadFeedId: 2,
        },
      ],
      3,
    );
    await changed(group);
    expect(existing.close).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledOnce();
  });
  it('removes a missing group without recreating it on an empty sync', async () => {
    const existing = card(group);
    workerScope.registration.getNotifications = vi
      .fn()
      .mockResolvedValue([existing]);
    await changed(group);
    expect(existing.close).toHaveBeenCalledOnce();
    await sync(0);
    expect(show).not.toHaveBeenCalled();
  });
  it('lets a completed state stream remove a card while thread reconstruction is pending', async () => {
    await storage.applyStateFeedPage(
      [
        {
          feedId: 1,
          type: 'REQUEST_HEAD',
          body: { requestEndId: '8', requestReadId: '0' },
        },
      ],
      1,
    );

    const request = card(personal, 'soms-card-personal');
    const chat = card();
    workerScope.registration.getNotifications = vi
      .fn()
      .mockResolvedValue([request, chat]);
    await changed(personal);
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.lastCall?.[1]).toMatchObject({
      silent: true,
      tag: request.tag,
    });
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: {
          mode: 'delta',
          items: [
            {
              feedId: 2,
              type: 'REQUEST_HEAD',
              body: { requestEndId: '8', requestReadId: '8' },
            },
          ],
          scannedThrough: 2,
          stateFeedEndId: 2,
          hasMore: false,
        },
      }),
    );
    await sync(2, 'state');
    expect(request.close).toHaveBeenCalledOnce();
    expect(chat.close).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith({
      type: SOMS_NOTIF_MSG.STATE_COMMITTED,
      loginSessionId,
      userId,
      feedId: 2,
    });
  });
  it('delivers warm request taps and waits for Home on cold request taps', async () => {
    const warm = card(group);
    await dispatch('notificationclick', { notification: warm });
    expectOpen(post, warm);
    expect(warm.close).toHaveBeenCalledOnce();
    workerScope.clients.matchAll = vi.fn().mockResolvedValue([]);
    const cold = card(personal, 'soms-card-personal');
    const destination = vi.fn(consume);
    openWindow.mockImplementation(async () => {
      await home({ type: 'window', postMessage: destination, focus });
      return { id: 'new-page' };
    });
    await dispatch('notificationclick', { notification: cold });
    expect(openWindow).toHaveBeenCalledWith('/');
    expectOpen(destination, cold);
    expect(cold.close).toHaveBeenCalledOnce();
  });
  it('uses the login store rather than last-user and subscription identity copies', async () => {
    await preferences.set('soms.lastUserId', 123456);
    await preferences.remove('push-registration:/api/v1');
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    expect(show).toHaveBeenCalledWith(
      'peer@test',
      expect.objectContaining({
        data: expect.objectContaining({
          target: { kind: 'thread', threadId: 7 },
          latestSeq: 1,
          loginSessionId,
          notificationId: expect.stringMatching(/^soms-card-/),
          sessionId,
        }),
      }),
    );
  });

  it('ignores background push once cleanup is durably committed', async () => {
    const sessionStore = new SessionStore();
    const saved = await sessionStore.read();
    await sessionStore.beginCleaning(saved.session!.id);
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    expect(show).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await sessionStore.read()).identity).toBeNull();
  });

  it('ignores push work after logout while leaving the old cache on disk', async () => {
    const sessionStore = new SessionStore();
    const saved = await sessionStore.read();
    const cache = saved!.session!;
    await sessionStore.beginCleaning(cache.id);
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    await dispatch('push', {
      data: {
        json: () => ({
          type: 'PUSH_HEALTH_PROBE',
          probeId: '12345678-1234-1234-1234-123456789abc',
        }),
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect((await indexedDB.databases()).map((item) => item.name)).toContain(
      cache.indexedDbName,
    );
  });

  it('acknowledges a real probe and displays a test notification without syncing messages', async () => {
    const probeId = '12345678-1234-1234-1234-123456789abc';
    await dispatch('push', {
      data: { json: () => ({ type: 'PUSH_HEALTH_PROBE', probeId }) },
    });
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/devices/push-probes/' + probeId + '/ack',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
    );
    expect(show).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ tag: 'soms-push-probe' }),
    );
    expect(post).not.toHaveBeenCalled();
  });

  it('does not display a previous session probe rejected by the server', async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ code: 10007 }), { status: 200 }),
    );
    await dispatch('push', {
      data: {
        json: () => ({
          type: 'PUSH_HEALTH_PROBE',
          probeId: '12345678-1234-1234-1234-123456789abc',
        }),
      },
    });
    expect(show).not.toHaveBeenCalled();
  });

  it.each([undefined, null, 42, '', '../other', 'a'.repeat(36), '12345678-1234-1234-1234-123456789abc?x'])
    ('ignores malformed probe ID %j before sending an acknowledgment', async (probeId) => {
      await dispatch('push', {
        data: { json: () => ({ type: 'PUSH_HEALTH_PROBE', probeId, ts: Date.now() }) },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(show).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
      expect(await readNotificationSince()).toBe(0);
    });
  it('ignores malformed push JSON without requesting an arbitrary URL', async () => {
    await dispatch('push', { data: { json: () => JSON.parse('../other') } });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });
  it('consumes the unified feed, posts a notification and wakes the page after committing', async () => {
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/v1/thread-feed');
    expect(
      JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).previewCount,
    ).toBe(1);
    expect(show).toHaveBeenCalledWith(
      'peer@test',
      expect.objectContaining({
        body: 'Hello',
        data: expect.objectContaining({
          target: { kind: 'thread', threadId: 7 },
          latestSeq: 1,
          loginSessionId,
          notificationId: expect.stringMatching(/^soms-card-/),
          sessionId,
        }),
      }),
    );
    expect((await storage.readAccountState()).threadFeedCursor).toBe(1);
    expect(post).toHaveBeenCalledWith({
      type: SOMS_NOTIF_MSG.THREAD_COMMITTED,
      loginSessionId,
      userId,
      feedId: 1,
      heads: [
        {
          threadId: 7,
          threadFeedId: 1,
          seq: 1,
          author: { account: 'peer', namespaceId: 1 },
        },
      ],
    });
    expect(await readNotificationSince()).toBe(1);
  });
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    'suppresses only the focused chat when visible=%s and focused=%s',
    async (v, f) => {
      visible = v;
      windowFocused = f;
      post.mockImplementation((message: {type: string}, ports?: MessagePort[]) => {
        if (message.type === SOMS_NOTIF_MSG.FOCUSED_THREAD)
          ports![0].postMessage({ loginSessionId, threadId: 7 });
      });
      await push();
      expect(show).toHaveBeenCalledTimes(v && f ? 0 : 1);
      expect(post).toHaveBeenCalledTimes(v && f ? 2 : 1);
      expect(post.mock.calls.some(([m]) => m.type === SOMS_NOTIF_MSG.THREAD_COMMITTED)).toBe(true);
      expect(await readNotificationSince()).toBe(1);
    },
  );
  it('removes only the focused card when a target is reprojected', async () => {
    await sync();
    const { active } = installSystemCards([7, 8]);
    visible = true;
    post.mockImplementation((message: { type: string }, ports?: MessagePort[]) => {
      if (message.type === SOMS_NOTIF_MSG.FOCUSED_THREAD)
        ports![0].postMessage({ loginSessionId, threadId: 7 });
    });
    await changed(thread);
    expect([...active.keys()]).toEqual(['soms-card-8']);
    expect(await readNotificationSince()).toBe(1);
  });
  it('still delivers other threads when a different chat has focus', async () => {
    visible = true;
    post.mockImplementation((message: {type: string}, ports?: MessagePort[]) => {
      if (message.type === SOMS_NOTIF_MSG.FOCUSED_THREAD)
        ports![0].postMessage({ loginSessionId, threadId: 8 });
    });
    await push();
    expect(show).toHaveBeenCalledOnce();
  });
  it('keeps the commit but skips a foreground alert when the page cannot answer', async () => {
    visible = true;
    post.mockImplementation(() => {});
    await push();
    expect(show).not.toHaveBeenCalled();
    expect(await readNotificationSince()).toBe(1);
  });
  it('silently updates a locally read chat and removes only its card when the server confirms zero unread', async () => {
    visible = true;
    await sync();
    const { active } = installSystemCards([7, 8]);
    await storage.advanceThreadRead(7, 1);
    await changed(thread);
    expect(show.mock.lastCall?.[1]).toMatchObject({
      tag: 'soms-card-7',
      silent: true,
    });
    expect(active.size).toBe(2);
    const state = threadFeedSnapshot(7, {
      publisherNamespaceId: 1,
      profileAccount: 'peer',
      profileRev: 1,
      alias: 'peer@test',
      messageEndSeq: 1,
      author: { account: 'peer', namespaceId: 1 },
    });
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: {
          items: [
            {
              ...state,
              threadFeedId: 2,
              lastReadSeq: 1,
              unreadCount: 0,
              notificationPreviews: [],
            },
          ],
          through: 2,
          scannedThrough: 2,
          threadFeedEndId: 2,
          hasMore: false,
        },
      }),
    );
    await sync(2);
    expect([...active.keys()]).toEqual(['soms-card-8']);
    expect(show).toHaveBeenCalledTimes(2);
  });
  it('projects a page sync exactly once without a push wake', async () => {
    await sync();
    expect(show).toHaveBeenCalledWith(
      'peer@test',
      expect.objectContaining({ body: 'Hello' }),
    );
    expect(await readNotificationSince()).toBe(1);
    await sync();
    expect(show).toHaveBeenCalledOnce();
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(post).toHaveBeenLastCalledWith({
      type: SOMS_NOTIF_MSG.THREAD_COMMITTED,
      loginSessionId,
      userId,
      feedId: 1,
    });
  });
  it.each([true, false])(
    'silently reprojects the durable target without fetching when visible=%s',
    async (v) => {
      visible = v;
      await sync();
      show.mockClear();
      fetchSpy.mockClear();
      await changed(thread);
      expect(show).toHaveBeenCalledExactlyOnceWith(
        'peer@test',
        expect.objectContaining({
          body: 'Hello',
          silent: true,
          renotify: false,
        }),
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await readNotificationSince()).toBe(1);
    },
  );
  it('removes only the affected missing target', async () => {
    const { active } = installSystemCards([7, 8]);
    await changed(thread);
    expect([...active.keys()]).toEqual(['soms-card-8']);
    expect(show).not.toHaveBeenCalled();
  });
  it('ignores commands from a different login', async () => {
    const other = createSessionCacheDescriptor().id;
    const { active } = installSystemCards([7]);
    await sync(1, 'thread', other);
    await changed(thread, other);
    expect(active.size).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(await readNotificationSince()).toBe(0);
  });
  function installSystemCards(threads: number[]) {
    const active = new Map<string, Notification>();
    const add = (threadId: number, suffix = String(threadId)) => {
      const tag = `soms-card-${suffix}`;
      const card = {
        tag,
        data: {
          target: { kind: 'thread', threadId },
          sessionId,
          loginSessionId,
          notificationId: tag,
          latestSeq: 1,
        },
        body: 'Before fetch',
        close: () => {
          if (active.get(tag) === card) active.delete(tag);
        },
      } as Notification;
      active.set(tag, card);
      return card;
    };
    threads.forEach((thread) => add(thread));
    vi.spyOn(workerScope.registration, 'getNotifications').mockImplementation(
      async (options) =>
        [...active.values()].filter(
          (card) => !options?.tag || card.tag === options.tag,
        ),
    );
    show.mockImplementation(
      async (_title: string, options: NotificationOptions) => {
        const card = {
          tag: options.tag!,
          data: options.data,
          body: options.body,
          close: () => {
            if (active.get(card.tag) === card) active.delete(card.tag);
          },
        } as Notification;
        active.set(card.tag, card);
      },
    );
    return { active, add };
  }

  it('cleans only foreign cards on Home initialization without pausing push', async () => {
    const current = card(),
      foreign = card(
        thread,
        'soms-card-old',
        createSessionCacheDescriptor().id,
      ),
      probe = card(thread, 'soms-push-probe', '');
    workerScope.registration.getNotifications = vi
      .fn()
      .mockResolvedValue([current, foreign, probe]);
    expect(await home()).toHaveBeenCalledWith({ ok: true });
    expect(foreign.close).toHaveBeenCalledOnce();
    expect(current.close).not.toHaveBeenCalled();
    expect(probe.close).not.toHaveBeenCalled();
    await push();
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(show.mock.lastCall?.[1]).toMatchObject({
      tag: current.tag,
      body: 'Hello',
    });
  });
  it.each(['push', 'sync'])(
    'updates only changed OS cards after restart via %s',
    async (mode) => {
      const { active } = installSystemCards([7, 8]);
      await home();
      installPushWorker(workerScope);
      await (mode === 'push' ? push() : sync());
      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(active.get('soms-card-7')?.body).toContain('Hello');
      expect(active.get('soms-card-8')?.body).toBe('Before fetch');
      await sync();
      expect(show).toHaveBeenCalledOnce();
      await changed({ kind: 'thread', threadId: 8 });
      expect([...active.keys()]).toEqual(['soms-card-7']);
    },
  );
  it('keeps committed cards when a subsequent page fails and resumes at the committed cursor', async () => {
    const { active } = installSystemCards([7, 8]);
    const fixture = await (
      await fetchSpy.getMockImplementation()!('/fixture')
    ).json();
    fetchSpy
      .mockResolvedValueOnce(
        Response.json({
          code: 0,
          data: {
            ...fixture.data,
            through: 2,
            threadFeedEndId: 2,
            hasMore: true,
          },
        }),
      )
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        Response.json({
          code: 0,
          data: {
            items: [],
            through: 2,
            scannedThrough: 2,
            threadFeedEndId: 2,
            hasMore: false,
          },
        }),
      );
    await sync(2);
    expect(await readNotificationSince()).toBe(1);
    expect(active.get('soms-card-7')?.body).toContain('Hello');
    expect(active.size).toBe(2);
    await push(2);
    expect(JSON.parse(fetchSpy.mock.calls[2][1].body)).toMatchObject({
      after: 1,
      through: 2,
    });
    expect((await storage.readAccountState()).threadFeedCursor).toBe(2);
    expect(show).toHaveBeenCalledOnce();
  });
  it('does not recreate dismissed cards on empty sync after restart', async () => {
    const { active } = installSystemCards([7, 8]);
    await sync();
    active.get('soms-card-7')!.close();
    installPushWorker(workerScope);
    show.mockClear();
    await sync();
    expect([...active.keys()]).toEqual(['soms-card-8']);
    expect(show).not.toHaveBeenCalled();
  });
  it('rejects cleanup from an expired Home session', async () => {
    const { active } = installSystemCards([7]);
    expect(
      await home(undefined, createSessionCacheDescriptor().id),
    ).toHaveBeenCalledWith({
      ok: false,
      error: expect.stringContaining('session expired'),
    });
    expect(active.size).toBe(1);
    expect(workerScope.registration.getNotifications).not.toHaveBeenCalled();
  });
  it('resets the alert cooldown on explicit session cleanup', async () => {
    const fixture = await (
      await fetchSpy.getMockImplementation()!('/fixture')
    ).json();
    for (const id of [1, 2, 3]) {
      const item = { ...fixture.data.items[0], threadFeedId: id, threadId: id };
      fetchSpy.mockResolvedValueOnce(
        Response.json({
          code: 0,
          data: {
            items: [item],
            through: id,
            scannedThrough: id,
            threadFeedEndId: id,
            hasMore: false,
          },
        }),
      );
      if (id === 3)
        await dispatch('message', { data: { type: SOMS_NOTIF_MSG.RESET } });
      await push(id);
    }
    expect(show.mock.calls.map(([, options]) => options.silent)).toEqual([
      false,
      true,
      false,
    ]);
  });
  it('allows offline updates with no document', async () => {
    const { active } = installSystemCards([7]);
    workerScope.clients.matchAll = vi.fn().mockResolvedValue([]);
    await push();
    expect(active.get('soms-card-7')?.body).toContain('Hello');
    expect(post).not.toHaveBeenCalled();
  });
  it('finishes an admitted push before Home cleanup without redisplaying the card', async () => {
    installSystemCards([7]);
    const response = await fetchSpy.getMockImplementation()!(
      '/api/v1/thread-feed',
    );
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fetchSpy.mockImplementationOnce(async () => {
      await pending;
      return response;
    });
    const pushing = dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());

    const initializing = home();
    expect(show).not.toHaveBeenCalled();
    finish();
    await pushing;
    expect(await initializing).toHaveBeenCalledWith({ ok: true });
    expect(show).toHaveBeenCalledOnce();
  });
  it('uses the current OS intersection and removes expired targets explicitly', async () => {
    const { active } = installSystemCards([7, 8]);
    await push();
    await changed({ kind: 'thread', threadId: 8 });
    await changed(thread);
    expect([...active.keys()]).toEqual(['soms-card-7']);
    expect(show.mock.lastCall?.[1]).toMatchObject({
      tag: 'soms-card-7',
      silent: true,
      renotify: false,
    });
    show.mockClear();
    await push();
    expect(show).not.toHaveBeenCalled();
  });
  it('deduplicates after a successful OS replacement', async () => {
    const { active, add } = installSystemCards([7]);
    add(7, 'duplicate');
    show.mockRejectedValueOnce(new Error('OS unavailable'));
    await push();
    expect(active.size).toBe(2);
    await changed(thread);
    expect(show.mock.lastCall?.[1]).toMatchObject({
      tag: 'soms-card-7',
      silent: true,
    });
    expect([...active.keys()]).toEqual(['soms-card-7']);
  });
  it('does not reuse the identity of a card consumed during fetch', async () => {
    const { active } = installSystemCards([7]);
    const response = await fetchSpy.getMockImplementation()!(
      '/api/v1/thread-feed',
    );
    fetchSpy.mockImplementationOnce(async () => {
      await dispatch('notificationclick', {
        notification: active.get('soms-card-7')!,
      });
      return response;
    });
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });

    expect(active.has('soms-card-7')).toBe(false);
    expect(active.size).toBe(1);
    expect(show).toHaveBeenCalledOnce();
    expect([...active.values()][0].body).toContain('Hello');
  });
  it('preserves cards on failed fetch and updates retained identities on retry', async () => {
    const { active } = installSystemCards([7, 8]);
    fetchSpy.mockRejectedValueOnce(new Error('offline'));
    await push();
    expect([...active.keys()]).toEqual(['soms-card-7', 'soms-card-8']);
    expect(show).not.toHaveBeenCalled();
    active.get('soms-card-8')!.close();
    await push();
    expect([...active.keys()]).toEqual(['soms-card-7']);
    expect(active.get('soms-card-7')?.body).toContain('Hello');
  });
  it('retries failed reconstruction from complete merged state without recapturing new instances', async () => {
    const { active, add } = installSystemCards([7]);
    show.mockRejectedValueOnce(new Error('OS unavailable'));
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    expect(active.get('soms-card-7')?.body).toBe('Before fetch');
    const later = add(8, 'later');
    show.mockClear();
    fetchSpy.mockClear();
    await changed(thread);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledOnce();
    expect(active.get('soms-card-7')?.body).toContain('Hello');
    expect(active.get(later.tag)).toBe(later);
  });

  it('explicit reconstruction includes unchanged merged states while an empty delta stays empty', async () => {
    const copy = threadNotificationCopy('en');
    const first = await syncPushThreads(
      storage,
      userId,
      async () => (await fetch('/api/v1/thread-feed')).json(),
      preferences,
      copy,
      vi.fn(),
    );
    expect(first.error).toBeUndefined();
    expect(first.notifications).toHaveLength(1);
    const noRequest = vi.fn(async () => {
      throw new Error('already synchronized');
    });
    const delta = await syncPushThreads(
      storage,
      1,
      noRequest,
      preferences,
      copy,
      vi.fn(),
    );
    expect(delta.notifications).toEqual([]);
    expect(noRequest).not.toHaveBeenCalled();
    const merged = await storage.getThreadStates();

    const project = (target: Target) =>
      projectNotificationTarget(storage, target, preferences, copy);
    expect(merged).toHaveLength(1);
    expect(await project(thread)).toEqual({
      ...first.notifications[0],
      silent: true,
    });
    expect(await project({ kind: 'thread', threadId: 8 })).toBeNull();
    await preferences.set('notificationEnabled', false);
    try {
      expect(await project(thread)).toBeNull();
    } finally {
      await preferences.remove('notificationEnabled');
    }
  });
  it('shows a page-requested sync once when it consumed the feed before push', async () => {
    await sync();
    expect(show).toHaveBeenCalledOnce();
    fetchSpy.mockClear();
    await push();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledOnce();
    expect(await readNotificationSince()).toBe(1);
  });
  it('does not suppress a page notification when the page already consumed the target', async () => {
    await storage.mergeThreadStates([], 1);
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(await readNotificationSince()).toBe(0);
  });

  it('keeps the card until the page confirms consumption', async () => {
    const notification = card();
    post.mockImplementationOnce((_message, ports) =>
      ports[0].postMessage('rejected'),
    );
    await dispatch('notificationclick', { notification });
    expectOpen(post, notification);
    expect(notification.close).not.toHaveBeenCalled();
  });
  it('ignores a previous local login on the same account', async () => {
    await dispatch('notificationclick', {
      notification: card(
        thread,
        'soms-card-old',
        createSessionCacheDescriptor().id,
      ),
    });
    expect(post).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });
  it('rejects legacy, mismatched, malformed and logged-out receipts', async () => {
    const valid = card();
    for (const data of [
      { threadId: 7 },
      { threadId: 7, userId },
      { threadId: 7, sessionId: 0 },
      { ...valid.data, notificationId: 'wrong' },
      ...[undefined, null, -1, '8', 0.5, 2147483648].map((latestSeq) => ({
        ...valid.data,
        latestSeq,
      })),
    ]) {
      await dispatch('notificationclick', { notification: { ...valid, data } });
    }
    await new SessionStore().beginCleaning(loginSessionId);
    await dispatch('notificationclick', { notification: valid });
    expect(valid.close).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });
  it('routes a body tap without an action request', async () => {
    const notification = card();
    await dispatch('notificationclick', { notification });
    expectOpen(post, notification);
    expect(focus).toHaveBeenCalledOnce();
    expect(openWindow).not.toHaveBeenCalled();
    expect(notification.close).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('reuses an existing page when the lock owner cannot be matched', async () => {
    workerScope.navigator.locks.query = vi.fn().mockResolvedValue({
      held: [{ name: ACTIVE_PAGE_LOCK, clientId: 'missing-page' }],
      pending: [],
    });
    const notification = card();
    await dispatch('notificationclick', { notification });
    expectOpen(post, notification);
    expect(focus).toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    'ignores admin pages with an existing chat page=%s',
    async (existing) => {
      const admin = {
        id: 'admin',
        url: 'https://chat.test/admin/',
        focused: true,
        visibilityState: 'visible',
        postMessage: vi.fn(consume),
        focus: vi.fn().mockResolvedValue(undefined),
      };
      const chat = {
        id: 'chat',
        type: 'window',
        url: 'https://chat.test/',
        focused: false,
        visibilityState: 'hidden',
        postMessage: post,
        focus,
      };
      workerScope.clients.matchAll = vi
        .fn()
        .mockResolvedValue(existing ? [admin, chat] : [admin]);
      openWindow.mockImplementation(async () => {
        await home(chat);
        return chat;
      });
      const notification = card();
      await dispatch('notificationclick', { notification });
      expect(admin.postMessage).not.toHaveBeenCalled();
      expect(admin.focus).not.toHaveBeenCalled();
      if (existing) expect(openWindow).not.toHaveBeenCalled();
      else expect(openWindow).toHaveBeenCalledWith('/');
      expectOpen(post, notification);
      expect(focus).toHaveBeenCalledOnce();
      expect(notification.close).toHaveBeenCalledOnce();
    },
  );
  it('can present a server count without a self profile when no optimistic correction is needed', async () => {
    await dispatch('push', {
      data: { json: () => ({ type: 'NEW_MESSAGE', threadFeedEndId: 1 }) },
    });
    expect(show).toHaveBeenCalled();
    expect((await storage.readAccountState()).threadFeedCursor).toBe(1);
  });
});
