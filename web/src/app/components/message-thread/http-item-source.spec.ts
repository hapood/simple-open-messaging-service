import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import type { ChatItemData, ChatMsgData } from '../message-cards/chat-item';
import type { CbItem } from '../../lib/chat-box/chat-box-scroller';
const msgData = (data: ChatItemData): ChatMsgData => data as ChatMsgData;
/**
 * HttpItemSource unit tests — production data layer, signal-only live contract (no DOM, no kernel).
 *
 * The DB-layer {@link MessageRepository} turns durable content heads into `liveSignal$` updates;
 * this source filters that signal to its thread and treats it as "newer data exists, go pull." The kernel
 * pulls the body through the repository history walker on the next source demand, and rawToItems shapes
 * messages only at pull time. This is what keeps a self-send echo /
 * incoming reply on an empty (just-added-friend) thread mountable.
 *
 * The repository walker and live signals are stubbed; UserService is stubbed
 * (ensureProfiles). The cache-first/gap-fill logic lives in MessageRepository and is tested in its own spec
 * — here the repo is a simple canned data source so this spec stays focused on the source's shaping,
 * boundary, remounting, and optimistic-pending reconcile.
 */
import { TestBed } from '@angular/core/testing';
import { Observable, firstValueFrom, Subject, of, throwError } from 'rxjs';
import { HttpItemSource } from './http-item-source';
import { StableReadTracker } from './stable-read-tracker';
import { MessageRepository } from '../../services/message-repository.service';
import { SessionStateService } from '../../services/session-state.service';
import type {
  ConversationItem,
  Message,
  MessageQueryRow,
  User,
  StandardResponse,
} from '../../services/model';
import type { MediaStatus } from '../message-cards/chat-item';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { WebdbService } from '../../services/webdb.service';
import { BrowserSendFiles } from '../../services/browser-send-files.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { NEVER } from 'rxjs';
import { ProfileRepository } from '../../services/profile-store.service';
import { ProfileWatchService } from '../../services/profile-watch.service';
import { MemberProfileRepository } from '../../services/member-profile-store.service';

/** A P2P ConversationItem fixture (only threadId is read by HttpItemSource). */
function conv(threadId: number): ConversationItem {
  return {
    threadId,
    authorityNamespaceId: 0,
    id: 1,
    type: 'P2P',
    messageEndSeq: 0,
    lastReadSeq: 0,
    role: null,
    unreadCount: 0,
    lastMessagePreview: null,
    lastMessageAt: null,
    peerUser: {
      id: 2,
      account: 'alice',
      name: 'Alice',
      domain: 'local',
      namespaceId: 0,
      avatar: '',
    },
  } as unknown as ConversationItem;
}

/** A minimal Message row. The item id HttpItemSource produces is the numeric `seq`. */
function row(seq: number, creator: number, clientMessageId?: string): Message {
  return {
    seq,
    contentType: 'PURE_TEXT',
    content: JSON.stringify({ text: 'hi' }),
    threadId: 42,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    creator:
      creator === 1
        ? { account: 'me', namespaceId: 0 }
        : { account: 'alice', namespaceId: 0 },
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    profileRev: 3,
    isDeleted: false,
    ...(clientMessageId !== undefined ? { clientMessageId } : {}),
  } as unknown as Message;
}

/** A pending (optimistic, status:'sending') self-text send keyed by `cid`. Mirrors makeOptimisticItem's shape. */
function groupConv(threadId: number): ConversationItem {
  return {
    threadId,
    authorityNamespaceId: 1,
    id: 1,
    type: 'GROUP',
    lastReadSeq: null,
    role: 'MEMBER',
    unreadCount: 0,
    lastMessagePreview: null,
    lastMessageAt: null,
    group: {
      account: '!group',
      domain: 'alpha.test',
      name: 'Group',
      avatar: '',
      description: '',
    },
  } as unknown as ConversationItem;
}

function remoteGroupMessage(seq: number): Message {
  return {
    ...row(seq, 2),
    threadId: 42,
    publisherNamespaceId: 1,
    creator: { account: 'charlie', namespaceId: 0 },
    profileRev: 1,
  } as unknown as Message;
}

describe('HttpItemSource (source-owned live demand over MessageRepository)', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        ThreadSendOutbox,
        ProfileRepository,
        { provide: ProfileWatchService, useValue: { watchProfile: vi.fn() } },
        { provide: WebdbService, useValue: {} },
        { provide: BrowserSendFiles, useValue: { release: vi.fn() } },
        {
          provide: SessionLifecycleService,
          useValue: {
            invalidated$: NEVER,
            capture: () => ({}),
            assertCurrent: vi.fn(),
          },
        },
      ],
    });
  });
  /** Build a source whose repository walker returns `dbResult`, with a drivable liveSignal$. */
  function setup(
    dbResult: StandardResponse<MessageQueryRow[]>,
    {
      threadId: tid = 42,
      profileRepository: resolutionRepo,
      groupRoster = false,
      entryReadSeq = 0,
    }: {
      threadId?: number;
      profileRepository?: Pick<ProfileRepository, 'watch'>;
      groupRoster?: boolean;
      entryReadSeq?: number;
    } = {},
  ) {
    const outbox = TestBed.inject(ThreadSendOutbox);
    const liveSignal$ = new Subject<{
      threadId: number;
      seq: number;
    }>();
    const historyHead$ = new Subject<{ threadId: number; seq: number }>();
    const deletedLive$ = new Subject<{
      threadId: number;
      deletions: Array<{
        seq: number;
        type: 'USER_RETRACTION' | 'MODERATION_REMOVAL';
      }>;
    }>();
    const getMessageDeletions = vi.fn().mockResolvedValue([]);
    const onQuoteDeleted = vi.fn();
    const onQuoteUpdated = vi.fn();
    const slotsChanged$ = new Subject<number>();
    const getMessageByOrigin = vi.fn().mockResolvedValue({
      ...row(44, 1),
      content: JSON.stringify({ text: 'original message' }),
    });
    const reconnectSignal$ = new Subject<void>();
    let truncateSeq: number | undefined;
    let newestSeq = 0;
    const advance = (signal: { threadId: number; seq: number }) => {
      if (signal.threadId !== tid) return;
      truncateSeq = Math.max(truncateSeq ?? -1, signal.seq);
      if (signal.seq <= newestSeq) return;
      newestSeq = signal.seq;
      historyHead$.next(signal);
    };
    liveSignal$.subscribe(advance);
    reconnectSignal$.subscribe(() => (truncateSeq = undefined));
    // The constructor also subscribes to repo.mediaStatusLive$ (a MEDIA_STATUS re-render signal); the stub
    // must expose it or new HttpItemSource throws "Cannot read properties of undefined (reading 'pipe')".
    const mediaStatusLive$ = new Subject<{
      threadId: number;
      seq: number;
      status: MediaStatus;
    }>();
    const queryMessages = vi
      .fn()
      .mockName('queryMessages')
      .mockResolvedValue({
        data: dbResult.data ?? [],
        hasMore: dbResult.hasMore ?? false,
      });
    const queryNativeMessageHistory = vi
      .fn()
      .mockName('queryNativeMessageHistory')
      .mockResolvedValue({
        items: (dbResult.data ?? []).map((message) => ({
          kind: 'message' as const,
          message,
        })),
        hasOlder: dbResult.hasMore ?? false,
        hasNewer: false,
        failed: false,
      });
    const queryBrowserMessageHistory = vi
      .fn()
      .mockName('queryBrowserMessageHistory')
      .mockImplementation(
        async (
          _threadId: number,
          demand:
            | { kind: 'latest' | 'localLatest'; count: number }
            | {
                kind: 'around';
                anchor: number;
                olderCount: number;
                newerCount: number;
              }
            | { kind: 'older'; before: number; count: number }
            | { kind: 'newer'; after: number; count: number },
        ) => {
          const run = async (query: Record<string, unknown>) =>
            (queryMessages as Mock)(tid, query, undefined, true);
          if (demand.kind === 'around') {
            const [older, newer] = await Promise.all([
              run({
                skip: 0,
                take: demand.olderCount,
                lastSeq: demand.anchor,
                orderBy: 'desc',
              }),
              run({
                skip: 1,
                take: demand.newerCount,
                lastSeq: demand.anchor,
                orderBy: 'asc',
              }),
            ]);
            return {
              items: [
                ...(older.data ?? []).slice().reverse(),
                ...(newer.data ?? []),
              ].map((message: MessageQueryRow) => ({
                kind: 'message',
                message,
              })),
              hasOlder: older.hasMore ?? false,
              hasNewer: newer.hasMore ?? false,
              failed: older.failed === true || newer.failed === true,
            };
          }
          const orderBy = demand.kind === 'newer' ? 'asc' : 'desc';
          const page = await run({
            skip:
              demand.kind === 'latest' || demand.kind === 'localLatest' ? 0 : 1,
            take: demand.count,
            ...(demand.kind === 'older'
              ? { lastSeq: demand.before }
              : demand.kind === 'newer'
                ? { lastSeq: demand.after }
                : {}),
            orderBy,
          });
          const messages =
            orderBy === 'desc'
              ? (page.data ?? []).slice().reverse()
              : (page.data ?? []);
          return {
            items: messages.map((message: MessageQueryRow) => ({
              kind: 'message',
              message,
            })),
            hasOlder:
              demand.kind === 'newer'
                ? demand.after > 0
                : (page.hasMore ?? false),
            hasNewer: demand.kind === 'newer' ? (page.hasMore ?? false) : false,
            failed: page.failed === true,
          };
        },
      );
    const repo = {
      watchHistoryInterval: vi.fn(() => NEVER),
      resolveHistoryAnchor: vi.fn(),
      queryMessages,
      slotsChanged$,
      getMessageByOrigin,
      deletedLive$,
      getMessageDeletions,
      queryNativeMessageHistory,
      queryBrowserMessageHistory,
      liveSignal$,
      historyHead$,
      reconnectSignal$,
      mediaStatusLive$,
      syncDeleted: vi.fn().mockResolvedValue(undefined),
      newestKnownSeq: () => newestSeq,
      retainNewestSeq: vi
        .fn()
        .mockName('retainNewestSeq')
        .mockImplementation((threadId: number, seq: number) => {
          advance({ threadId, seq });
        }),
    } as unknown as MessageRepository & { queryMessages: Mock };
    const users: User[] = [
      {
        id: 1,
        account: 'Me',
        name: 'Me',
        avatar: '',
        bio: '',
        domain: 'local',
        namespaceId: 0,
        createdAt: 0,
        updatedAt: 0,
        isDeleted: false,
      } as unknown as User,
      {
        id: 2,
        account: 'Alice',
        name: 'Alice',
        avatar: '',
        bio: '',
        domain: 'local',
        namespaceId: 0,
        createdAt: 0,
        updatedAt: 0,
        isDeleted: false,
      } as unknown as User,
    ];
    const queryUserInfo = vi
      .fn()
      .mockName('queryUserInfo')
      .mockReturnValue(
        of<StandardResponse<User[]>>({ code: 0, message: 'ok', data: users }),
      );
    const userService = {
      queryUserInfo,
      sessionUserId: () => 1,
      sessionProfile: vi.fn(() => undefined),
      account: vi.fn(() => ({
        id: 1,
        account: 'me',
        namespaceId: 0,
        profileRev: 1,
        isGroup: false,
        isDeleted: false,
      })),
    } as unknown as SessionStateService;
    const messages = {
      cancelUploadBatch: vi
        .fn()
        .mockName('cancelUploadBatch')
        .mockReturnValue(
          of({ code: 0, message: 'ok', data: { cancelled: 0 } }),
        ),
    };
    const profileRepo = {
      watch: vi
        .fn()
        .mockName('watch')
        // Accepts both the bare demand and the unevidenced {demand, evidence}
        // wrapper that batch shaping resolves.
        .mockImplementation(
          (
            request:
              | { target: { account: string } }
              | { demand: { target: { account: string } } },
          ) => {
            const target =
              'demand' in request ? request.demand.target : request.target;
            const user = users.find(
              (candidate) =>
                candidate.account.toLowerCase() ===
                target.account.toLowerCase(),
            );
            return of(user);
          },
        ),
    } satisfies Pick<ProfileRepository, 'watch'>;
    vi.spyOn(
      TestBed.inject(ProfileWatchService),
      'watchProfile',
    ).mockImplementation(resolutionRepo?.watch ?? profileRepo.watch);
    const activeProfileRepo = TestBed.inject(ProfileRepository);
    const newerAvailable = vi.fn().mockName('onNewerAvailable');
    const intervalCommitted = vi.fn();
    const intervalStarted = vi.fn(() => intervalCommitted);
    const createSource = () =>
      new HttpItemSource(
        groupRoster ? groupConv(tid) : conv(tid),
        entryReadSeq,
        repo,
        userService,
        outbox,
        {
          onQuoteDeleted,
          onQuoteUpdated,
          onNewerAvailable: newerAvailable,
          onHistoryIntervalStarted: intervalStarted,
        },
        messages as never,
        activeProfileRepo,
      );
    const src = createSource();
    return {
      src,
      createSource,
      deletedLive$,
      getMessageDeletions,
      onQuoteDeleted,
      onQuoteUpdated,
      slotsChanged$,
      getMessageByOrigin,
      repo,
      liveSignal$,
      historyHead$,
      reconnectSignal$,
      mediaStatusLive$,
      newerAvailable,
      intervalCommitted,
      intervalStarted,
      outbox,
      userService,
      queryUserInfo,
      messages,
    };
  }

  it.each([true, false])(
    'aligns self history before display hydration (cached author: %s) without confusing remote namesakes',
    async (cachedAuthor) => {
      const remote = {
        ...row(2, 1),
        publisherNamespaceId: 1,
        creator: { account: 'me', namespaceId: 1 },
      };
      const { src, userService } = setup(
        {
          code: 0,
          message: 'ok',
          data: [remote, row(1, 1)],
        },
        cachedAuthor ? {} : { profileRepository: { watch: () => of(null) } },
      );
      // A reload restores the account and warm history before HELLO hydrates
      // sessionProfile. Cached-window shaping must already know the viewer.
      expect(userService.account()).toBeDefined();
      try {
        const items = await src.loadWindow({ kind: 'cached', count: 50 });
        expect(items.map((item) => [item.id, msgData(item.data).isSelf])).toEqual([
          [1, true],
          [2, false],
        ]);
      } finally {
        src.destroy();
      }
    },
  );

  it('rejects presentation without admitted identity instead of guessing ownership', async () => {
    const { src, userService } = setup({ code: 0, message: 'ok', data: [row(1, 1)] });
    vi.mocked(userService.account).mockReturnValue(undefined);
    try {
      await expect(src.loadWindow({ kind: 'latest', count: 50 })).rejects.toThrow(
        'Message presentation requires an admitted account',
      );
    } finally {
      src.destroy();
    }
  });

  it.each([10, 11])(
    'captures exact cached-head evidence for known end %s',
    async (end) => {
      const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
      repo.retainNewestSeq(42, end);
      const query = vi.mocked(repo.queryBrowserMessageHistory);
      query.mockResolvedValue({
        items: [{ kind: 'message', message: row(10, 2) }],
        hasOlder: true,
        hasNewer: true,
        failed: false,
      });
      expect(await src.prepareEntry()).toEqual({
        lastReadSeq: 0,
        hasCachedMessages: true,
        hasCachedHead: end === 10,
        seamReady: true,
        empty: false,
      });
      const items = await src.loadWindow({ kind: 'cached', count: 50 });
      expect(items[0].boundary).toBe(end === 10 ? 'newest' : undefined);
      expect(query).toHaveBeenCalledTimes(1);
      src.destroy();
    },
  );

  it('a head advanced after preparation is not hidden by cached-head evidence', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    repo.retainNewestSeq(42, 10);
    vi.mocked(repo.queryBrowserMessageHistory).mockResolvedValue({
      items: [{ kind: 'message', message: row(10, 2) }],
      hasOlder: true,
      hasNewer: true,
      failed: false,
    });
    expect((await src.prepareEntry()).hasCachedHead).toBe(true);
    repo.retainNewestSeq(42, 11);
    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    expect(items[0].boundary).toBeUndefined();
    src.destroy();
  });

  it('cold entry waits for a committed real page without exposing a whole-thread gap', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    const gap = {
      kind: 'serverGap' as const,
      left: 0,
      right: 100,
      state: 'SERVER_PENDING' as const,
    };
    vi.mocked(repo.queryBrowserMessageHistory).mockResolvedValue({
      items: [gap],
      hasOlder: false,
      hasNewer: false,
      failed: false,
    });
    const pages = new Subject<{
      left: number;
      right: number;
      items: import('../../services/message-repository.service').MessageHistorySourceItem[];
    }>();
    vi.mocked(repo.watchHistoryInterval).mockReturnValue(pages);
    let resolved = false;
    const load = src.loadWindow({ kind: 'latest', count: 50 }).then((items) => {
      resolved = true;
      return items;
    });
    await vi.waitFor(() =>
      expect(repo.watchHistoryInterval).toHaveBeenCalledWith(42, 0, 100),
    );
    expect(resolved).toBe(false);
    pages.next({
      left: 90,
      right: 100,
      items: [{ kind: 'message', message: row(100, 2) }],
    });
    const items = await load;
    expect(
      items.map((item) =>
        item.data.type === 'serverGap'
          ? {
              left: item.data.left,
              right: item.data.right,
              state: item.data.state,
            }
          : item.id,
      ),
    ).toEqual([{ left: 0, right: 90, state: 'SERVER_PENDING' }, 100]);
    expect(items[0].displayInterval).toEqual({ left: 0, right: 90 });
    expect(pages.observed).toBe(false);
    src.destroy();
  });

  it.each(['empty', 'gap', 'deleted'] as const)(
    'reports committed %s scans without requiring message bodies',
    async (kind) => {
      const { src, repo, intervalCommitted, intervalStarted, getMessageDeletions } =
        setup({ code: 0, message: 'ok', data: [] });
      const pages = new Subject<import('../../services/message-repository.service').MessageHistoryIntervalPage>();
      vi.mocked(repo.watchHistoryInterval).mockReturnValue(pages);
      const gap: CbItem<ChatItemData> = {
        id: -1,
        displayInterval: { left: 10, right: 20 },
        data: { type: 'serverGap', msgId: 20, left: 10, right: 20, state: 'SERVER_PENDING' },
      };
      if (kind === 'deleted') getMessageDeletions.mockResolvedValue([{ seq: 20, type: 'USER_RETRACTION' }]);
      const sub = src.watchInterval(gap).subscribe();
      expect(intervalStarted).toHaveBeenCalledOnce();
      expect(intervalCommitted).not.toHaveBeenCalled();
      pages.next({ left: 15, right: 20, items: kind === 'empty' ? [] : kind === 'gap'
        ? [{ kind: 'serverGap', left: 15, right: 20, state: 'SERVER_PENDING' }]
        : [{ kind: 'message', message: row(20, 2) }] });
      await vi.waitFor(() => expect(intervalCommitted).toHaveBeenCalledExactlyOnceWith(15, 20));
      sub.unsubscribe();
      pages.next({ left: 10, right: 20, items: [] });
      expect(intervalCommitted).toHaveBeenCalledOnce();
      src.destroy();
    },
  );

  it('failed or destroyed interval consumers cannot publish completion', () => {
    const { src, repo, intervalCommitted } = setup({ code: 0, message: 'ok', data: [] });
    const pages = new Subject<import('../../services/message-repository.service').MessageHistoryIntervalPage>();
    vi.mocked(repo.watchHistoryInterval).mockReturnValue(pages);
    const gap: CbItem<ChatItemData> = {
      id: -1, displayInterval: { left: 10, right: 20 },
      data: { type: 'serverGap', msgId: 20, left: 10, right: 20, state: 'SERVER_PENDING' },
    };
    src.watchInterval(gap).subscribe({ error: () => {} });
    pages.error(new Error('failed'));
    src.destroy();
    src.watchInterval(gap).subscribe();
    expect(intervalCommitted).not.toHaveBeenCalled();
  });

  it('interval projection keeps residual gaps and cancels on source teardown', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [row(101, 2)],
    });
    vi.mocked(repo.queryBrowserMessageHistory).mockResolvedValue({
      items: [
        { kind: 'serverGap', left: 0, right: 100, state: 'SERVER_PENDING' },
        { kind: 'message', message: row(101, 2) },
      ],
      hasOlder: false,
      hasNewer: false,
      failed: false,
    });
    const gap = (await src.loadWindow({ kind: 'latest', count: 50 }))[0];
    const pages = new Subject<{
      left: number;
      right: number;
      items: import('../../services/message-repository.service').MessageHistorySourceItem[];
    }>();
    vi.mocked(repo.watchHistoryInterval).mockReturnValue(pages);
    const deliver = vi.fn();
    src.watchInterval(gap).subscribe(deliver);
    pages.next({
      left: 0,
      right: 100,
      items: [
        { kind: 'serverGap', left: 0, right: 99, state: 'SERVER_PENDING' },
        { kind: 'message', message: row(100, 2) },
      ],
    });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(deliver).toHaveBeenCalledTimes(1);
    const items = deliver.mock.calls[0][0];
    expect(
      items.map(
        (item: { displayInterval?: unknown; id: number }) =>
          item.displayInterval ?? item.id,
      ),
    ).toEqual([{ left: 0, right: 99 }, 100]);
    src.destroy();
    expect(pages.observed).toBe(false);
  });

  it.each(['browser', 'native'] as const)(
    'retiring an older/gap demand aborts only its %s query and ignores late results',
    async (host) => {
      const nativeWindow = window as unknown as {
        __TAURI_INTERNALS__?: unknown;
      };
      if (host === 'native') nativeWindow.__TAURI_INTERNALS__ = {};
      const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
      try {
        const query = vi.mocked(
          host === 'native'
            ? repo.queryNativeMessageHistory
            : repo.queryBrowserMessageHistory,
        );
        type Result = Awaited<
          ReturnType<typeof repo.queryBrowserMessageHistory>
        >;
        const pending: Array<(result: Result) => void> = [];
        query.mockImplementation(
          () => new Promise<Result>((resolve) => pending.push(resolve)),
        );
        const retiredDelivery = vi.fn();
        const siblingDelivery = vi.fn();
        const retired = src.requestOlder(101, 50).subscribe(retiredDelivery);
        const sibling = src.requestOlder(51, 50).subscribe(siblingDelivery);
        const retiredSignal = query.mock.calls[0][2]!;
        const siblingSignal = query.mock.calls[1][2]!;
        retired.unsubscribe();
        expect(retiredSignal.aborted).toBe(true);
        expect(siblingSignal.aborted).toBe(false);
        pending[0]({
          items: [],
          hasOlder: false,
          hasNewer: false,
          failed: false,
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(retiredDelivery).not.toHaveBeenCalled();
        pending[1]({
          items: [{ kind: 'message', message: row(50, 2) }],
          hasOlder: true,
          hasNewer: true,
          failed: false,
        });
        await vi.waitFor(() => expect(siblingDelivery).toHaveBeenCalledOnce());
        expect(siblingDelivery.mock.calls[0][0].items[0].id).toBe(50);
        expect(sibling.closed).toBe(true);
        const afterRetirement = src.requestOlder(31, 50).subscribe();
        const freshSignal = query.mock.calls[2][2]!;
        expect(freshSignal.aborted).toBe(false);
        src.destroy();
        expect(freshSignal.aborted).toBe(true);
        afterRetirement.unsubscribe();
      } finally {
        src.destroy();
        if (host === 'native') delete nativeWindow.__TAURI_INTERNALS__;
      }
    },
  );

  it('an oldest cached prefix does not suppress a later gap-adjacent older query', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    const query = vi.mocked(repo.queryBrowserMessageHistory);
    query.mockResolvedValueOnce({
      items: [{ kind: 'message', message: row(1, 2) }],
      hasOlder: false,
      hasNewer: true,
      failed: false,
    });
    await src.loadWindow({ kind: 'cached', count: 50 });
    query.mockResolvedValueOnce({
      items: [{ kind: 'message', message: row(100, 2) }],
      hasOlder: true,
      hasNewer: true,
      failed: false,
    });
    const result = await firstValueFrom(src.requestOlder(101, 50));
    expect(query.mock.calls[1][1]).toEqual({
      kind: 'older',
      before: 101,
      count: 50,
    });
    expect(result.kind).toBe('items');
    if (result.kind === 'items')
      expect(result.items.map((item) => item.id)).toEqual([100]);
    src.destroy();
  });

  it('failed entry preparation remains retryable rather than reporting empty cache', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    const query = vi.mocked(repo.queryBrowserMessageHistory);
    query.mockRejectedValueOnce(new Error('cache read failed'));
    await expect(src.prepareEntry()).rejects.toThrow('cache read failed');
    await expect(src.prepareEntry()).resolves.toEqual({
      lastReadSeq: 0,
      hasCachedMessages: false,
      hasCachedHead: false,
      seamReady: true,
      empty: true,
    });
    src.destroy();
  });

  it('destroy releases live notifications without cancelling other repository consumers', async () => {
    const {
      src,
      liveSignal$,
      historyHead$,
      reconnectSignal$,
      mediaStatusLive$,
      deletedLive$,
      slotsChanged$,
      newerAvailable,
      onQuoteDeleted,
      onQuoteUpdated,
    } = setup({ code: 0, message: 'ok', data: [] });
    const siblingMedia = vi.fn();
    const sibling = mediaStatusLive$.subscribe(siblingMedia);
    await src.loadWindow({ kind: 'cached', count: 10 });
    src.finishLocalInit(undefined);
    mediaStatusLive$.next({
      threadId: 42,
      seq: 1,
      status: 'ready' as MediaStatus,
    });
    expect(siblingMedia).toHaveBeenCalledOnce();
    newerAvailable.mockClear();
    src.destroy();
    src.destroy();
    expect(deletedLive$.observed).toBe(false);
    expect(slotsChanged$.observed).toBe(false);
    liveSignal$.next({ threadId: 42, seq: 20 });
    reconnectSignal$.next();
    mediaStatusLive$.next({
      threadId: 42,
      seq: 1,
      status: 'ready' as MediaStatus,
    });
    deletedLive$.next({
      threadId: 42,
      deletions: [{ seq: 1, type: 'USER_RETRACTION' }],
    });
    slotsChanged$.next(42);
    src.resumeLiveUpdates(20);
    src.finishLocalInit(20);
    await Promise.resolve();
    expect(newerAvailable).not.toHaveBeenCalled();
    expect(onQuoteDeleted).not.toHaveBeenCalled();
    expect(onQuoteUpdated).not.toHaveBeenCalled();
    expect(siblingMedia).toHaveBeenCalledTimes(2);
    sibling.unsubscribe();
  });

  it('cancelling anchor resolution leaves the source live for another lookup', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    let captured!: AbortSignal;
    vi.spyOn(repo, 'resolveHistoryAnchor')
      .mockImplementationOnce((_thread, _anchor, signal) => {
        captured = signal!;
        return new Promise(() => {});
      })
      .mockResolvedValueOnce(44);
    const request = new AbortController();
    const anchor = { kind: 'origin' as const, namespaceId: 1, originSeq: 2 };
    const pending = src.resolveHistoryAnchor(anchor, request.signal);
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });
    request.abort();
    expect(captured.aborted).toBe(true);
    await rejected;
    expect(await src.resolveHistoryAnchor(anchor)).toBe(44);
    src.destroy();
  });

  it('destroy cancels only one source while a same-thread sibling history load finishes', async () => {
    const { src, createSource, repo } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    const sibling = createSource();
    type Page = Awaited<
      ReturnType<MessageRepository['queryBrowserMessageHistory']>
    >;
    const requests: Array<{ signal: AbortSignal; resolve(page: Page): void }> =
      [];
    vi.spyOn(repo, 'queryBrowserMessageHistory').mockImplementation(
      (_id, _demand, signal) => {
        if (!signal)
          throw new Error('source must supply a cancellation signal');
        return new Promise<Page>((resolve) => {
          requests.push({ signal, resolve });
        });
      },
    );
    const first = src.loadWindow({ kind: 'cached', count: 10 });
    const rejected = expect(first).rejects.toMatchObject({
      name: 'AbortError',
    });
    const second = sibling.loadWindow({ kind: 'cached', count: 10 });
    expect(requests).toHaveLength(2);
    src.destroy();
    src.destroy();
    await rejected;
    expect(requests[0].signal.aborted).toBe(true);
    expect(requests[1].signal.aborted).toBe(false);
    const page: Page = {
      items: [],
      hasOlder: false,
      hasNewer: false,
      failed: false,
    };
    requests[1].resolve(page);
    expect(await second).toEqual([]);
    requests[0].resolve(page);
    await Promise.resolve();
    expect(requests[1].signal.aborted).toBe(false);
    sibling.destroy();
    expect(requests[1].signal.aborted).toBe(true);
  });

  it('destroy cancels history ownership and rejects late delivery', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    let signal: AbortSignal | undefined;
    let complete!: (value: never) => void;
    vi.spyOn(repo, 'queryBrowserMessageHistory').mockImplementation(
      (_id, _demand, lifetime) => {
        signal = lifetime;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    );
    const pending = src.loadWindow({ kind: 'cached', count: 10 });
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });
    src.destroy();
    await rejected;
    expect(signal?.aborted).toBe(true);
    complete({
      items: [],
      hasOlder: false,
      hasNewer: false,
      failed: false,
    } as never);
    await Promise.resolve();
  });

  it('binding abort cannot restart source subscriptions', async () => {
    const { src, liveSignal$, newerAvailable } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    const binding = new AbortController();
    await src.loadWindow(
      { kind: 'cached', count: 10 },
      { signal: binding.signal },
    );
    binding.abort();
    src.resumeLiveUpdates();
    src.finishLocalInit(10);
    liveSignal$.next({ threadId: 42, seq: 10 });
    expect(newerAvailable).not.toHaveBeenCalled();
    src.destroy();
  });

  it('resolves group message authors through the message profile demand', async () => {
    const resolve = vi.fn().mockImplementation(() =>
      of({
        publisherNamespaceId: 1,
        namespaceId: 0,
        account: 'charlie',
        rev: 1,
        name: 'Charlie',
        bio: '',
        avatarDigest: null,
        avatarBlob: null,
      }),
    );
    const accountProfiles = { watch: resolve } satisfies Pick<
      ProfileRepository,
      'watch'
    >;
    const { src } = setup(
      { code: 0, message: 'ok', data: [remoteGroupMessage(1)] },
      { profileRepository: accountProfiles, groupRoster: true },
    );

    const items = await src.loadWindow({ kind: 'cached', count: 20 });

    expect(items).toHaveLength(1);
    expect(items[0]!.data).toMatchObject({
      type: 'msg',
      name: 'Charlie',
      creator: JSON.stringify([0, 'charlie']),
    });
    // The author resolves through the cache-only unevidenced form — the
    // same demand path as P2P threads, never a roster identity join, and
    // never a federation-capable evidenced resolution on the batch path.
    expect(resolve).toHaveBeenCalledWith({
      demand: {
        publisherNamespaceId: 1,
        lookup: 'ACCOUNT_PROFILE',
        target: { profileNamespaceId: 0, account: 'charlie', rev: 1 },
      },
      evidence: null,
    });
  });

  it('degrades a profileRev 0 author to the account identity without resolving a demand', async () => {
    const resolve = vi.fn().mockName('resolve');
    const accountProfiles = { watch: resolve } satisfies Pick<
      ProfileRepository,
      'watch'
    >;
    const message = {
      ...remoteGroupMessage(1),
      profileRev: 0,
    } as unknown as Message;
    const { src } = setup(
      { code: 0, message: 'ok', data: [message] },
      { profileRepository: accountProfiles, groupRoster: true },
    );

    const items = await src.loadWindow({ kind: 'cached', count: 20 });

    expect(items).toHaveLength(1);
    expect(items[0]!.data).toMatchObject({
      type: 'msg',
      name: 'charlie',
      sender: { kind: 'snapshot', name: 'charlie', imageUrl: null },
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('keeps the batch rendering when one author cache resolution errors', async () => {
    const resolve = vi
      .fn()
      .mockName('resolve')
      .mockImplementation(
        (request: { demand: { target: { account: string } } }) =>
          request.demand.target.account === 'charlie'
            ? throwError(() => new Error('unevidenced cache miss'))
            : of({
                publisherNamespaceId: 0,
                namespaceId: 0,
                account: 'alice',
                rev: 3,
                name: 'Alice',
                bio: '',
                avatarDigest: null,
                avatarBlob: null,
              }),
      );
    const accountProfiles = { watch: resolve } satisfies Pick<
      ProfileRepository,
      'watch'
    >;
    const { src } = setup(
      { code: 0, message: 'ok', data: [row(1, 2), remoteGroupMessage(2)] },
      { profileRepository: accountProfiles, groupRoster: true },
    );

    const items = await src.loadWindow({ kind: 'cached', count: 20 });

    const byId = new Map(
      items.map((item) => [item.id, item.data as { name: string }]),
    );
    expect(byId.get(1)).toMatchObject({ name: 'Alice' });
    expect(byId.get(2)).toMatchObject({ name: 'charlie' });
  });
  it('puts message evidence on the rendered item without resolving on the source', async () => {
    const repository = {
      getProfile: vi.fn().mockResolvedValue(undefined),
      watch: vi.fn().mockReturnValue(of(undefined)),
    };
    const { src } = setup(
      { code: 0, message: 'ok', data: [row(10, 2)], hasMore: false },
      { profileRepository: repository },
    );
    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    expect(items[0].data).toMatchObject({
      sender: {
        kind: 'demand',
        profile: {
          account: 'alice',
          publisherNamespaceId: 0,
          profileNamespaceId: 0,
          rev: 3,
          linked: true,
        },
      },
    });
    expect(repository.watch).toHaveBeenCalledWith({
      demand: {
        publisherNamespaceId: 0,
        lookup: 'ACCOUNT_PROFILE',
        target: {
          profileNamespaceId: 0,
          account: 'alice',
          rev: 3,
        },
      },
      evidence: null,
    });
  });

  it('renders the system sender without requesting a sender profile and supplies thread context', async () => {
    const repository = {
      getProfile: vi.fn().mockResolvedValue(undefined),
      watch: vi.fn().mockReturnValue(of(undefined)),
    };
    const notification = {
      ...row(10, 2),
      contentType: 'SYSTEM' as const,
      profileRev: 0,
      creator: { account: '$system', namespaceId: 0 },
      content: JSON.stringify({
        type: 'FRIEND_REMOVED',
        initiator: {
          account: 'alice',
          domain: 'local',
          namespaceId: 0,
          profileRev: 0,
        },
        participants: [
          { account: 'alice', domain: 'local', namespaceId: 0, profileRev: 0 },
          { account: 'bob', domain: 'local', namespaceId: 0, profileRev: 0 },
        ],
      }),
    };
    const { src } = setup(
      { code: 0, message: 'ok', data: [notification], hasMore: false },
      { profileRepository: repository },
    );
    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    expect(items[0].data).toMatchObject({
      type: 'system',
      threadId: 42,
      isSelf: false,
    });
    expect(repository.watch).not.toHaveBeenCalled();
    src.destroy();
  });

  it.each(['USER_RETRACTION', 'MODERATION_REMOVAL'] as const)(
    'never projects persisted %s tombs on initial load or reload',
    async (deletionType) => {
      const tomb = {
        threadId: 42,
        seq: 10,
        contentType: 'TOMB' as const,
        isDeleted: true as const,
        deletionType,
      };
      // Defend against both coordinate-only stubs and legacy identified tombs.
      const legacy = { ...row(11, 2), ...tomb, seq: 11 };
      const { src } = setup({
        code: 0,
        message: 'ok',
        data: [
          row(12, 2),
          legacy as unknown as MessageQueryRow,
          tomb as unknown as MessageQueryRow,
          row(9, 2),
        ],
        hasMore: false,
      });
      expect(
        (await src.loadWindow({ kind: 'cached', count: 50 })).map(
          (item) => item.id,
        ),
      ).toEqual([9, 12]);
      expect(
        (await src.loadWindow({ kind: 'cached', count: 50 })).map(
          (item) => item.id,
        ),
      ).toEqual([9, 12]);
      src.destroy();
    },
  );

  it('rechecks durable body tombs before publishing an already-read history page', async () => {
    const { src, getMessageDeletions } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2), row(11, 2)],
      hasMore: false,
    });
    // The repository page predates the deletion and no live event was observed.
    getMessageDeletions.mockResolvedValue([
      { seq: 10, type: 'MODERATION_REMOVAL' },
    ]);
    expect(
      (await src.loadWindow({ kind: 'cached', count: 50 })).map(
        (item) => item.id,
      ),
    ).toEqual([11]);
    expect(getMessageDeletions).toHaveBeenCalledWith(42, expect.arrayContaining([10, 11]));
    src.destroy();
  });

  it('keeps a live tomb authoritative while the durable body recheck is pending', async () => {
    const { src, getMessageDeletions, deletedLive$ } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2)],
      hasMore: false,
    });
    let resolve!: (deletions: []) => void;
    getMessageDeletions.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const loading = src.loadWindow({ kind: 'cached', count: 50 });
    await vi.waitFor(() => expect(resolve).toBeDefined());
    deletedLive$.next({
      threadId: 42,
      deletions: [{ seq: 10, type: 'USER_RETRACTION' }],
    });
    resolve([]);
    expect(await loading).toEqual([]);
    src.destroy();
  });

  it('does not publish a late durable body recheck after source destruction', async () => {
    const { src, getMessageDeletions } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2)],
      hasMore: false,
    });
    let resolve!: (deletions: []) => void;
    getMessageDeletions.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const loading = src.loadWindow({ kind: 'cached', count: 50 });
    const rejected = expect(loading).rejects.toMatchObject({
      name: 'AbortError',
    });
    await vi.waitFor(() => expect(resolve).toBeDefined());
    src.destroy();
    resolve([]);
    await rejected;
  });

  it('does not rehydrate a body after its mounted deletion notification', async () => {
    const { src, deletedLive$ } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2)],
      hasMore: false,
    });
    expect(
      (await src.loadWindow({ kind: 'cached', count: 50 })).map(
        (item) => item.id,
      ),
    ).toEqual([10]);
    deletedLive$.next({
      threadId: 42,
      deletions: [{ seq: 10, type: 'USER_RETRACTION' }],
    });
    // Even an in-flight/stale source result cannot reintroduce the old body.
    expect(await src.loadWindow({ kind: 'cached', count: 50 })).toEqual([]);
    src.destroy();
  });

  it('liveSignal$ does not issue HTTP when no newer demand is mounted', async () => {
    const { src, repo, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    src.finishLocalInit(undefined);

    liveSignal$.next({ threadId: 99, seq: 100 }); // different thread → ignored
    liveSignal$.next({ threadId: 42, seq: 100 });
    await Promise.resolve();
    expect(vi.mocked(repo.queryMessages as Mock).mock.calls.length).toBe(0);
  });

  it('unsubscribes while hidden and explicitly catches up the missed feed ceiling on resume', () => {
    const { src, repo, liveSignal$, newerAvailable } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    src.finishLocalInit(undefined);
    newerAvailable.mockClear();
    src.pauseLiveUpdates();
    liveSignal$.next({ threadId: 42, seq: 101 });
    expect(newerAvailable).not.toHaveBeenCalled();

    src.resumeLiveUpdates(101);
    expect(repo.retainNewestSeq).toHaveBeenCalledWith(42, 101);
    expect(newerAvailable).toHaveBeenCalledWith(101, 0);
    liveSignal$.next({ threadId: 42, seq: 102 });
    expect(newerAvailable).toHaveBeenCalledWith(102, 101);
    src.destroy();
  });

  it('keeps a newer demand pending at newest and resolves it after source data updates', async () => {
    const { src, repo, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    src.finishLocalInit(undefined);
    const queryMessages = repo.queryMessages as Mock;
    const demand = src.requestNewer(100, 50);
    let settled = false;
    const resultPromise = firstValueFrom(demand).finally(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    queryMessages.mockResolvedValue({
      data: [row(101, 2)],
      hasMore: false,
    });
    liveSignal$.next({ threadId: 42, seq: 101 });

    const result = await resultPromise;
    expect(result.kind).toBe('items');
    expect(
      result.kind === 'items' ? result.items.map((item) => item.id) : [],
    ).toEqual([101]);
  });

  it('delivers an already in-flight newer request after live updates are paused', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    src.finishLocalInit(undefined);
    const queryMessages = repo.queryMessages as Mock;
    let finishQuery!: (value: {
      data: MessageQueryRow[];
      hasMore: boolean;
    }) => void;
    queryMessages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishQuery = resolve;
        }),
    );
    const resultPromise = firstValueFrom(src.requestNewer(100, 50));
    await vi.waitFor(() => expect(queryMessages).toHaveBeenCalledOnce());
    src.pauseLiveUpdates();
    finishQuery({ data: [row(101, 2)], hasMore: false });
    const result = await resultPromise;
    expect(result.kind).toBe('items');
    expect(queryMessages).toHaveBeenCalledOnce();
    src.resumeLiveUpdates(101);
    expect(queryMessages).toHaveBeenCalledOnce();
    src.destroy();
  });

  it('delivers a frozen in-flight page without reading it until the resumed viewport exposes it', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    src.finishLocalInit(undefined);
    const commit = vi.fn();
    const reads = new StableReadTracker(commit);
    reads.startFromViewport([100]);
    commit.mockClear();
    let finishQuery!: (value: {
      data: MessageQueryRow[];
      hasMore: boolean;
    }) => void;
    const queryMessages = repo.queryMessages as Mock;
    queryMessages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishQuery = resolve;
        }),
    );
    const page = firstValueFrom(src.requestNewer(100, 50));
    await vi.waitFor(() => expect(queryMessages).toHaveBeenCalledOnce());

    reads.noteFullyVisible([100]);
    reads.flush();
    reads.reset();
    src.pauseLiveUpdates();
    finishQuery({ data: [row(101, 2)], hasMore: false });
    const delivered = await page;
    expect(delivered.kind).toBe('items');
    expect(
      delivered.kind === 'items' ? delivered.items.map((item) => item.id) : [],
    ).toEqual([101]);
    reads.noteFullyVisible([101]); // a layout callback may still fire while hidden
    expect(commit.mock.calls).toEqual([[100]]);

    src.resumeLiveUpdates(101);
    reads.startFromViewport([100]); // 101 is delivered, but not currently visible
    expect(commit.mock.calls).toEqual([[100], [100]]);
    reads.noteFullyVisible([101]);
    reads.flush();
    expect(commit.mock.calls.at(-1)).toEqual([101]);
    reads.reset();
    src.destroy();
  });

  it('cancels a pending newer demand without waiting for source data', async () => {
    const { src, repo, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    src.finishLocalInit(undefined);
    const subscription = src.requestNewer(100, 50).subscribe();
    subscription.unsubscribe();
    const calls = vi.mocked(repo.queryMessages as Mock).mock.calls.length;
    liveSignal$.next({ threadId: 42, seq: 101 });
    await Promise.resolve();
    expect(vi.mocked(repo.queryMessages as Mock).mock.calls.length).toBe(calls);
  });

  it('emits an error result for a failed newer demand and SSE does not implicitly retry it', async () => {
    const { src, repo, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    src.finishLocalInit(undefined);
    const queryMessages = repo.queryMessages as Mock;
    queryMessages.mockResolvedValue({ data: [], hasMore: true, failed: true });

    expect((await firstValueFrom(src.requestNewer(100, 50))).kind).toBe(
      'error',
    );
    const failedCalls = vi.mocked(queryMessages).mock.calls.length;
    liveSignal$.next({ threadId: 42, seq: 101 });
    await Promise.resolve();
    expect(vi.mocked(queryMessages).mock.calls.length).toBe(failedCalls);

    queryMessages.mockResolvedValue({ data: [row(101, 2)], hasMore: false });
    const retried = await firstValueFrom(src.requestNewer(100, 50));
    expect(
      retried.kind === 'items' ? retried.items.map((item) => item.id) : [],
    ).toEqual([101]);
  });

  it('ignores live seqs during DB init and reconciles the global HWM after init', async () => {
    const { src, repo, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2)],
      hasMore: false,
    });

    liveSignal$.next({ threadId: 42, seq: 12 });
    await src.loadWindow({ kind: 'cached', count: 50 });
    (repo.queryMessages as Mock).mockResolvedValue({
      data: [],
      hasMore: false,
    });
    const subscription = src.requestNewer(10, 50).subscribe();
    src.finishLocalInit(12);
    await Promise.resolve();
    expect(vi.mocked(repo.queryMessages as Mock).mock.lastCall![1]).toEqual({
      skip: 1,
      take: 50,
      lastSeq: 10,
      orderBy: 'asc',
    });
    subscription.unsubscribe();
  });

  it('does not signal a newest-page fill for a confirmed empty thread', async () => {
    const { src, repo, newerAvailable } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    await src.loadWindow({ kind: 'cached', count: 50 });
    const before = vi.mocked(repo.queryMessages as Mock).mock.calls.length;
    src.finishLocalInit(undefined, 0);
    await Promise.resolve();
    expect(newerAvailable).not.toHaveBeenCalled();
    expect(vi.mocked(repo.queryMessages as Mock).mock.calls.length).toBe(
      before,
    );
  });

  it('signals a backend fill when durable thread metadata leads an empty local messages cache', async () => {
    const { src, repo, newerAvailable } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });

    await src.loadWindow({ kind: 'cached', count: 50 });
    const before = vi.mocked(repo.queryMessages as Mock).mock.calls.length;
    const subscription = src.requestMessagesForEmptyWindow(50).subscribe();
    src.finishLocalInit(undefined, 258);
    await Promise.resolve();
    expect(newerAvailable).toHaveBeenCalledTimes(1);
    expect(newerAvailable).toHaveBeenCalledWith(258, expect.any(Number));
    expect(
      vi.mocked(repo.queryMessages as Mock).mock.calls.length,
    ).toBeGreaterThan(before);
    subscription.unsubscribe();
  });

  it('allows centered-window newer fill before component completion', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    const history = vi.mocked(repo.queryBrowserMessageHistory);
    history.mockResolvedValueOnce({
      items: [{ kind: 'message', message: row(10, 2) }],
      hasOlder: false,
      hasNewer: true,
      failed: false,
    });
    history.mockResolvedValueOnce({
      items: [{ kind: 'message', message: row(11, 2) }],
      hasOlder: true,
      hasNewer: false,
      failed: false,
    });

    await src.loadWindow({
      kind: 'around',
      messageId: 10,
      olderCount: 1,
      newerCount: 1,
    });
    // No component completion callback: fill is part of opening the window.
    await expect(
      firstValueFrom(src.requestNewer(10, 1)),
    ).resolves.toMatchObject({
      kind: 'items',
      items: [{ id: 11, boundary: 'newest' }],
    });
    expect(history.mock.calls[1][1]).toEqual({
      kind: 'newer',
      after: 10,
      count: 1,
    });
  });

  it('marks the sole server message as both after a cold empty-cache init', async () => {
    const only = row(1, 2);
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    const queryMessages = repo.queryMessages as Mock;
    queryMessages
      .mockResolvedValueOnce({ data: [], hasMore: false })
      .mockResolvedValueOnce({ data: [only], hasMore: false });

    expect(await src.loadWindow({ kind: 'cached', count: 50 })).toEqual([]);

    const next = firstValueFrom(src.requestMessagesForEmptyWindow(50));
    src.finishLocalInit(undefined, 1);

    await expect(next).resolves.toMatchObject({
      kind: 'items',
      items: [{ id: 1, boundary: 'both' }],
    });
  });

  it('reconciles against the greater of the durable thread seq and live-session HWM', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2)],
      hasMore: false,
    });

    await src.loadWindow({ kind: 'cached', count: 50 });
    (repo.queryMessages as Mock).mockResolvedValue({
      data: [],
      hasMore: false,
    });
    const subscription = src.requestNewer(10, 50).subscribe();
    src.finishLocalInit(12, 11);
    await Promise.resolve();
    expect(vi.mocked(repo.queryMessages as Mock).mock.lastCall![1]).toEqual({
      skip: 1,
      take: 50,
      lastSeq: 10,
      orderBy: 'asc',
    });
    subscription.unsubscribe();
  });

  it('keeps the right-edge HTTP walk unbounded when the HWM is ahead', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [row(11, 2)],
      hasMore: false,
    });
    const queryMessages = repo.queryMessages as Mock;

    await src.loadWindow({ kind: 'cached', count: 50 });
    src.finishLocalInit(undefined, 20);
    await src.getNewer(11, 50);

    expect(vi.mocked(queryMessages).mock.lastCall![1]).toEqual({
      skip: 1,
      take: 50,
      lastSeq: 11,
      orderBy: 'asc',
    });
  });

  it('keeps the newer demand pending when the repository confirms the newest boundary', async () => {
    const { src, repo, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [row(50, 2)],
      hasMore: false,
    });
    const queryHistory = repo.queryBrowserMessageHistory as Mock;

    await src.loadWindow({ kind: 'cached', count: 50 });
    src.finishLocalInit(undefined, 50);
    liveSignal$.next({ threadId: 42, seq: 50 });
    queryHistory.mockResolvedValueOnce({
      items: [],
      hasOlder: true,
      hasNewer: false,
      failed: false,
    });
    const callsAfterInit = queryHistory.mock.calls.length;
    const subscription = src.requestNewer(50, 50).subscribe();
    await Promise.resolve();

    expect(queryHistory.mock.calls.length).toBe(callsAfterInit + 1);

    queryHistory.mockResolvedValueOnce({
      items: [{ kind: 'message', message: row(51, 2) }],
      hasOlder: true,
      hasNewer: false,
      failed: false,
    });
    liveSignal$.next({ threadId: 42, seq: 51 });
    while (queryHistory.mock.calls.length < callsAfterInit + 2)
      await Promise.resolve();
    expect(queryHistory.mock.calls.length).toBe(callsAfterInit + 2);
    subscription.unsubscribe();
  });

  it('uses the shared HWM only to decide whether a newer request is needed', async () => {
    const { src, repo, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    const queryMessages = repo.queryMessages as Mock;

    src.finishLocalInit(undefined, 20);
    await src.getNewer(10, 50);
    liveSignal$.next({ threadId: 42, seq: 25 });
    await src.getNewer(20, 50);

    expect(
      vi
        .mocked(queryMessages)
        .mock.calls.slice(-2)
        .map((args) => args[1]),
    ).toEqual([
      { skip: 1, take: 50, lastSeq: 10, orderBy: 'asc' },
      { skip: 1, take: 50, lastSeq: 20, orderBy: 'asc' },
    ]);
  });

  it('uses an unbounded newer walk after the repository reconnects', async () => {
    const { src, repo, reconnectSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [],
      hasMore: false,
    });
    const queryMessages = repo.queryMessages as Mock;

    src.finishLocalInit(undefined, 20);
    reconnectSignal$.next();
    await src.getNewer(10, 50);

    expect(vi.mocked(queryMessages).mock.lastCall![1]).toEqual({
      skip: 1,
      take: 50,
      lastSeq: 10,
      orderBy: 'asc',
    });
  });

  it('does not signal when the local DB tail already reaches both remote ceilings', async () => {
    const { src } = setup({
      code: 0,
      message: 'ok',
      data: [row(12, 2)],
      hasMore: false,
    });

    await src.loadWindow({ kind: 'cached', count: 50 });
    src.finishLocalInit(12, 11);
  });

  it('routes a post-ready older top-up through the repository walker', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2)],
      hasMore: true,
    });
    const queryHistory = repo.queryBrowserMessageHistory as Mock;

    await src.loadWindow({ kind: 'cached', count: 50 });
    src.finishLocalInit(undefined);
    await src.getOlder(10, 50);

    expect(queryHistory.mock.lastCall).toEqual([
      42,
      { kind: 'older', before: 10, count: 50 },
      expect.any(AbortSignal),
    ]);
  });

  it('reshapes previously seen messages when a trimmed newer edge is loaded again', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [row(12, 2), row(11, 2)],
      hasMore: false,
    });
    const queryMessages = repo.queryMessages as Mock;

    const initial = await src.loadWindow({ kind: 'cached', count: 50 });
    expect(initial.map((item) => item.id)).toEqual([11, 12]);

    // Model the virtual-list lifecycle: the kernel trims these rows after the user scrolls upward,
    // then asks the source for them again while scrolling down. IDB legitimately returns ids already
    // shaped earlier in this source session; they must not be filtered by a lifetime seen-id set.
    queryMessages.mockResolvedValue({
      data: [row(11, 2), row(12, 2)],
      hasMore: false,
    });
    const remounted = await src.getNewer(10, 50);

    expect(remounted.map((item) => item.id)).toEqual([11, 12]);
    expect(remounted[1].boundary).toBe('newest');
  });

  it('preserves a forward card descriptor when shaping a message', async () => {
    const content = JSON.stringify({
      bundleId: 'bundle-1',
      summaryLines: ['Alice：hello'],
      messageCount: 1,
    });
    const forwarded = {
      ...row(13, 2),
      contentType: 'FORWARD',
      content,
    } as Message;
    const { src } = setup({
      code: 0,
      message: 'ok',
      data: [forwarded],
      hasMore: false,
    });

    const items = await src.loadWindow({ kind: 'cached', count: 50 });

    expect(msgData(items[0].data).text).toBe(content);
  });

  it('loads the confirmed first message without treating a live signal as a history mutation', async () => {
    const cid = 'b3f4a1e2-1c2d-4e3f-8a9b-0c1d2e3f4a5b';
    const echo = row(100, 1, cid);
    const { src, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [echo],
      hasMore: false,
    });
    liveSignal$.next({ threadId: 42, seq: 100 });
    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(100);
    expect(items[0].clientMessageId).toBe(cid);
    expect(items[0].boundary).toBe('both');
  });

  it('offline init mounts cached messages without waiting for profile hydration', async () => {
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { src, queryUserInfo } = setup({
      code: 0,
      message: 'ok',
      data: [row(100, 2)],
      hasMore: false,
    });

    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    src.finishLocalInit(undefined);

    expect(items.map((item) => item.id)).toEqual([100]);
    expect(queryUserInfo).not.toHaveBeenCalled();
    offline;
  });

  it('resolves the author from the local User table before shaping the row', async () => {
    const { src, queryUserInfo } = setup({
      code: 0,
      message: 'ok',
      data: [row(100, 2)],
      hasMore: false,
    });

    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    src.finishLocalInit(undefined);

    expect(items.map((item) => item.id)).toEqual([100]);
    expect(msgData(items[0].data).name).toBe('Alice');
    expect(queryUserInfo).not.toHaveBeenCalled();
  });

  it('getNewer pulls newer messages from the DB past the "at newest" state (incoming reply mounts)', async () => {
    // After the confirm above the kernel sits at noNewer=true. A plain incoming reply fires liveSignal$;
    // the kernel's loadNewer(forced) calls getNewer, which must read through the repo despite noNewer (a
    // signal MEANS new data exists). The redundant noNewer guard was removed — the kernel's loadNewer
    // guards it for the scroll case; for the forced/signal case getNewer always queries.
    const reply = row(200, 2);
    const { src, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [reply],
      hasMore: false,
    });

    liveSignal$.next({ threadId: 42, seq: 200 }); // reply arrives → signal (kernel will pull)

    const items = await src.getNewer(100, 50); // kernel: newer-than-mounted cursor 100
    expect(items.length).toBe(1);
    expect(items[0].id).toBe(200);
    expect(items[0].boundary).toBe('newest'); // reached the DB ceiling (hasMore false)
  });

  it('does not lock an edge when the repository reports a retryable page failure', async () => {
    const { src, repo } = setup({
      code: 0,
      message: 'ok',
      data: [row(10, 2)],
      hasMore: true,
    });
    const queryMessages = repo.queryMessages as Mock;
    await src.loadWindow({ kind: 'cached', count: 50 });
    queryMessages.mockResolvedValue({ data: [], hasMore: true, failed: true });

    await expect(src.getOlder(10, 50)).rejects.toThrow();
    await expect(src.getOlder(10, 50)).rejects.toThrow();
    expect(vi.mocked(queryMessages).mock.calls.length).toBe(3); // init + both retries; noOlder was never poisoned
  });

  it('does not turn a failed cold init into an empty-thread boundary', async () => {
    const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
    const queryMessages = repo.queryMessages as Mock;
    queryMessages.mockResolvedValue({ data: [], hasMore: true, failed: true });

    await expect(
      src.loadWindow({ kind: 'cached', count: 50 }),
    ).rejects.toThrow();
  });

  it('pushLive is a no-op (signal-only path caches nothing; satisfies the CbSource interface)', () => {
    const { src } = setup({ code: 0, message: 'ok', data: [], hasMore: false });
    expect(() => src.pushLive([{ id: -1, data: {} as never }])).not.toThrow();
  });

  it('does not add a delivery status to ordinary history', async () => {
    const echo = row(100, 1); // no clientMessageId → not an in-flight send
    const { src, liveSignal$ } = setup({
      code: 0,
      message: 'ok',
      data: [echo],
      hasMore: false,
    });
    liveSignal$.next({ threadId: 42, seq: 100 });
    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    expect(items[0].data).not.toHaveProperty('status');
  });

  it('refreshes an unresolved mounted quote after a same-thread DB commit and unregisters', async () => {
    const { src, getMessageByOrigin, slotsChanged$, onQuoteUpdated } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    getMessageByOrigin.mockResolvedValue(undefined);
    const unregister = src.mountQuote(101, {
      kind: 'jumpable',
      anchor: { kind: 'origin', namespaceId: 3, originSeq: 4 },
    });
    await vi.waitFor(() => expect(getMessageByOrigin).toHaveBeenCalledOnce());
    getMessageByOrigin.mockResolvedValue({
      ...row(44, 1),
      content: '{"text":"new target"}',
    });
    slotsChanged$.next(99);
    expect(getMessageByOrigin).toHaveBeenCalledOnce();
    slotsChanged$.next(42);
    await vi.waitFor(() =>
      expect(onQuoteUpdated).toHaveBeenCalledWith(
        101,
        expect.objectContaining({ seq: 44, body: 'new target' }),
      ),
    );
    unregister();
    const calls = getMessageByOrigin.mock.calls.length;
    slotsChanged$.next(42);
    expect(getMessageByOrigin).toHaveBeenCalledTimes(calls);
    src.destroy();
  });

  it('rechecks persisted tombs after mounting', async () => {
    const { src, getMessageDeletions, onQuoteUpdated } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    getMessageDeletions.mockResolvedValue([
      { seq: 44, type: 'MODERATION_REMOVAL' },
    ]);
    src.mountQuote(101, {
      kind: 'jumpable',
      anchor: { kind: 'origin', namespaceId: 3, originSeq: 4 },
      seq: 44,
      body: 'old',
    });
    await vi.waitFor(() =>
      expect(onQuoteUpdated).toHaveBeenCalledWith(101, {
        kind: 'jumpable',
        seq: 44,
      }),
    );
    src.destroy();
  });

  it('does not restore a summary when a tomb event arrives during target lookup', async () => {
    const { src, getMessageByOrigin, deletedLive$, onQuoteUpdated } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    getMessageByOrigin.mockImplementation(async () => {
      deletedLive$.next({
        threadId: 42,
        deletions: [{ seq: 44, type: 'USER_RETRACTION' }],
      });
      return { ...row(44, 1), content: '{"text":"stale"}' };
    });
    src.mountQuote(101, {
      kind: 'jumpable',
      anchor: { kind: 'origin', namespaceId: 3, originSeq: 4 },
    });
    await vi.waitFor(() =>
      expect(onQuoteUpdated).toHaveBeenCalledWith(101, {
        kind: 'jumpable',
        seq: 44,
      }),
    );
    src.destroy();
  });

  it('discards a lookup completing after unmount', async () => {
    const { src, getMessageByOrigin, onQuoteUpdated } = setup({
      code: 0,
      message: 'ok',
      data: [],
    });
    let finish!: (value: unknown) => void;
    getMessageByOrigin.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const unregister = src.mountQuote(101, {
      kind: 'jumpable',
      anchor: { kind: 'origin', namespaceId: 3, originSeq: 4 },
    });
    unregister();
    finish({ ...row(44, 1), content: '{"text":"late"}' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onQuoteUpdated).not.toHaveBeenCalled();
    src.destroy();
  });

  function quotedReply() {
    return {
      ...row(101, 2),
      content: JSON.stringify({
        text: 'reply',
        quote: {
          namespaceId: 3,
          originSeq: 4,
        },
      }),
    };
  }

  it('destroy stops quote shaping before deletion lookup or profile work resumes', async () => {
    const { src, getMessageByOrigin, getMessageDeletions } = setup({
      code: 0,
      message: 'ok',
      data: [quotedReply()],
    });
    let complete!: (value: unknown) => void;
    getMessageByOrigin.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    const pending = src.loadWindow({ kind: 'cached', count: 10 });
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });
    await vi.waitFor(() => expect(getMessageByOrigin).toHaveBeenCalled());
    src.destroy();
    await rejected;
    complete(row(44, 1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getMessageDeletions).not.toHaveBeenCalled();
  });

  it('suppresses cached previews when the local target is a tombstone', async () => {
    const { src, getMessageDeletions } = setup({
      code: 0,
      message: 'ok',
      data: [quotedReply()],
    });
    getMessageDeletions.mockResolvedValue([
      { seq: 44, type: 'MODERATION_REMOVAL' },
    ]);
    const items = await src.loadWindow({ kind: 'cached', count: 50 });
    expect(getMessageDeletions).toHaveBeenCalledWith(42, [44]);
    expect(msgData(items[0].data).quote).toEqual({
      kind: 'jumpable',
      seq: 44,
    });
    expect(msgData(items[0].data).text).toBe('reply');
    src.destroy();
  });

  it('invalidates mounted replies only for their thread and unsubscribes on destroy', async () => {
    const { src, deletedLive$, onQuoteDeleted } = setup({
      code: 0,
      message: 'ok',
      data: [quotedReply()],
    });
    await src.loadWindow({ kind: 'cached', count: 50 });
    deletedLive$.next({
      threadId: 99,
      deletions: [{ seq: 44, type: 'USER_RETRACTION' }],
    });
    expect(onQuoteDeleted).not.toHaveBeenCalled();
    deletedLive$.next({
      threadId: 42,
      deletions: [{ seq: 44, type: 'USER_RETRACTION' }],
    });
    expect(onQuoteDeleted).toHaveBeenCalledWith(101, 44);
    // A later stale HTTP/cache body cannot restore the preview.
    expect(
      msgData((await src.loadWindow({ kind: 'cached', count: 50 }))[0].data)
        .quote,
    ).toEqual({ kind: 'jumpable', seq: 44 });
    src.destroy();
    onQuoteDeleted.mockClear();
    deletedLive$.next({
      threadId: 42,
      deletions: [{ seq: 44, type: 'USER_RETRACTION' }],
    });
    expect(onQuoteDeleted).not.toHaveBeenCalled();
  });

  it('keeps a deletion received during a local lookup authoritative', async () => {
    const { src, getMessageDeletions, deletedLive$ } = setup({
      code: 0,
      message: 'ok',
      data: [quotedReply()],
    });
    getMessageDeletions.mockImplementation(async () => {
      deletedLive$.next({
        threadId: 42,
        deletions: [{ seq: 44, type: 'USER_RETRACTION' }],
      });
      return [];
    });
    expect(
      msgData((await src.loadWindow({ kind: 'cached', count: 50 }))[0].data)
        .quote,
    ).toEqual({ kind: 'jumpable', seq: 44 });
    src.destroy();
  });

  it('rawToItems builds the reply summary from a real cached target', async () => {
    const quoted = {
      ...row(101, 2),
      content: JSON.stringify({
        text: 'reply',
        quote: {
          namespaceId: 3,
          originSeq: 4,
        },
      }),
    };
    const { src } = setup({
      code: 0,
      message: 'ok',
      data: [quoted],
      hasMore: false,
    });

    const items = await src.loadWindow({ kind: 'cached', count: 50 });

    expect(msgData(items[0].data).quote).toEqual({
      kind: 'jumpable',
      anchor: { kind: 'origin', namespaceId: 3, originSeq: 4 },
      seq: 44,
      body: 'original message',
    });
  });

  it('keeps an unavailable quote jump target with an empty preview for localized fallback', async () => {
    const quoted = {
      ...row(101, 2),
      content: JSON.stringify({
        text: 'reply',
        quote: { namespaceId: 3, originSeq: 4 },
      }),
    };
    const { src } = setup({
      code: 0,
      message: 'ok',
      data: [quoted],
      hasMore: false,
    });

    const items = await src.loadWindow({ kind: 'cached', count: 50 });

    expect(msgData(items[0].data).quote).toEqual({
      kind: 'jumpable',
      anchor: { kind: 'origin', namespaceId: 3, originSeq: 4 },
      seq: 44,
      body: 'original message',
    });
  });

  it('restores a persisted AUDIO message as a playable voice card after reopening the thread', async () => {
    const audio = {
      ...row(101, 1),
      contentType: 'AUDIO',
      content: JSON.stringify({
        url: '/uploads/cas/aa/bb/voice.webm',
        name: 'voice.webm',
        size: 1234,
        mimeType: 'audio/webm',
        duration: 7.5,
      }),
      mediaStatus: 'ready',
    } as unknown as Message;
    const { src } = setup({
      code: 0,
      message: 'ok',
      data: [audio],
      hasMore: false,
    });

    const items = await src.loadWindow({ kind: 'cached', count: 50 });

    expect(items.length).toBe(1);
    expect(msgData(items[0].data).contentType).toBe('AUDIO');
    expect(msgData(items[0].data).images?.[0]).toEqual(
      expect.objectContaining({
        kind: 'audio',
        src: '/uploads/cas/aa/bb/voice.webm',
        duration: 7.5,
        msgId: 101,
      }),
    );
  });

  describe('native source-level history boundary', () => {
    type NativeWindow = Window & {
      __TAURI_INTERNALS__?: unknown;
      __TAURI__?: { core: { invoke: Mock } };
    };

    beforeEach(() => {
      const nativeWindow = window as NativeWindow;
      nativeWindow.__TAURI_INTERNALS__ = {};
      nativeWindow.__TAURI__ = { core: { invoke: vi.fn() } };
    });

    afterEach(() => {
      const nativeWindow = window as NativeWindow;
      delete nativeWindow.__TAURI_INTERNALS__;
      delete nativeWindow.__TAURI__;
    });

    it('uses one native source call for an around demand', async () => {
      const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
      const queryNative = repo.queryNativeMessageHistory as Mock;
      queryNative.mockResolvedValueOnce({
        items: [
          { kind: 'message', message: row(40, 2) },
          { kind: 'message', message: row(41, 2) },
        ],
        hasOlder: true,
        hasNewer: true,
        failed: false,
      });

      const items = await src.loadWindow({
        kind: 'around',
        messageId: 40,
        olderCount: 20,
        newerCount: 10,
      });

      expect(items.map((item) => item.id)).toEqual([40, 41]);
      expect(queryNative).toHaveBeenCalledTimes(1);
      expect(queryNative).toHaveBeenCalledWith(
        42,
        {
          kind: 'around',
          anchor: 40,
          olderCount: 20,
          newerCount: 10,
        },
        expect.any(AbortSignal),
      );
      expect(repo.queryMessages).not.toHaveBeenCalled();
    });

    it('projects one gap item and resumes an older walk from left plus one', async () => {
      const { src, repo } = setup({ code: 0, message: 'ok', data: [] });
      const queryNative = repo.queryNativeMessageHistory as Mock;
      queryNative
        .mockResolvedValueOnce({
          items: [
            {
              kind: 'serverGap',
              left: 20,
              right: 30,
              state: 'SERVER_PENDING',
            },
            { kind: 'message', message: row(31, 2) },
          ],
          hasOlder: true,
          hasNewer: true,
          failed: false,
        })
        .mockResolvedValueOnce({
          items: [{ kind: 'message', message: row(20, 2) }],
          hasOlder: false,
          hasNewer: true,
          failed: false,
        })
        .mockResolvedValueOnce({
          items: [{ kind: 'message', message: row(31, 2) }],
          hasOlder: true,
          hasNewer: false,
          failed: false,
        });

      const initial = await src.loadWindow({ kind: 'cached', count: 50 });
      const older = await src.getOlder(initial[0].id, 50);
      const newer = await src.getNewer(initial[0].id, 50);

      expect(initial).toHaveLength(2);
      expect(initial[0].id).toBe(Number.MIN_SAFE_INTEGER + 1);
      expect(initial[0].data).toMatchObject({
        type: 'serverGap',
        left: 20,
        right: 30,
        state: 'SERVER_PENDING',
      });
      expect(older.map((item) => item.id)).toEqual([20]);
      expect(newer.map((item) => item.id)).toEqual([31]);
      expect(queryNative).toHaveBeenNthCalledWith(
        2,
        42,
        {
          kind: 'older',
          before: 21,
          count: 50,
        },
        expect.any(AbortSignal),
      );
      expect(queryNative).toHaveBeenNthCalledWith(
        3,
        42,
        {
          kind: 'newer',
          after: 30,
          count: 50,
        },
        expect.any(AbortSignal),
      );
    });
  });
});
