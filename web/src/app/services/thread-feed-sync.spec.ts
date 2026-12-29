import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountState } from '../../../../shared/account-state';
import { syncThreadFeed } from './thread-feed-sync';
import type { ThreadFeedSnapshot } from '../../../../shared/thread-attention';
import { threadFeedSnapshot } from './thread-feed.test-helper';
const snapshot = (feedId: number): ThreadFeedSnapshot => ({
  ...threadFeedSnapshot(7, {
    profileAccount: 'peer',
    publisherNamespaceId: 0,
    profileRev: 0,
  }),
  threadId: 7,
  threadFeedId: feedId,
  messageEndSeq: feedId,
  ...(feedId > 0 ? { author: { account: 'peer', namespaceId: 0 } } : {}),
  alias: null,
  profileRev: 0,
  joinRequestEndFeedId: 0,
  joinRequestReadFeedId: -1,
  groupInviteEndFeedId: 0,
  announcementReadFeedId: 0,
  lastReadSeq: 0,
  unreadCount: feedId,
});

function accountState(cursor: number): AccountState {
  return {
    selfProfile: null,
    selfIdentity: null,
    composerDrafts: [],
    threadFeedCursor: cursor,
    stateFeedId: null,
    stateFeedTarget: 0,
    stateFeedFullThrough: null,
    profileNamespaceChangeEndId: null,
    intentRequestEndId: null,
    intentRequestReadId: null,
    intentRequestOptimisticReadId: null,
  };
}

function storage() {
  let cursor = 0;
  return {
    async withThreadFeedLock<T>(run: () => Promise<T>): Promise<T> {
      return run();
    },
    readAccountState: vi.fn(async () => accountState(cursor)),
    mergeThreadStates: vi.fn(
      async (states: ThreadFeedSnapshot[], next: number) => {
        cursor = next;
        return {
          states: states.map((snapshot) => ({ ...snapshot, localReadSeq: 0 })),
          heads: states.map(({ threadId, threadFeedId, messageEndSeq, author }) => ({
            threadId, threadFeedId, seq: messageEndSeq, author: author!,
          })),
        };
      },
    ),
  };
}

function page(
  scannedThrough: number,
  through: number,
  head = through,
  items = [snapshot(scannedThrough)],
) {
  return {
    code: 0,
    data: {
      items,
      scannedThrough,
      through,
      threadFeedEndId: head,
      hasMore: scannedThrough < through,
    },
  };
}

describe('thread feed executor', () => {
  const completed = vi.fn<Parameters<typeof syncThreadFeed>[3]>();
  const heads = (seq: number) => [{ threadId: 7, threadFeedId: seq, seq, author: { account: 'peer', namespaceId: 0 } }];

  beforeEach(() => completed.mockClear());
  it('publishes completion only after each page commits its facts and cursor', async () => {
    const db = storage();
    const merge = db.mergeThreadStates.getMockImplementation()!;
    let release!: () => void;
    const pendingCommit = new Promise<void>((resolve) => {
      release = resolve;
    });
    db.mergeThreadStates.mockImplementationOnce(async (states, cursor) => {
      await pendingCommit;
      return merge(states, cursor);
    });
    const observedCursors: Promise<number | null>[] = [];
    const onCommitted = vi.fn((feedId: number) => {
      observedCursors.push(
        db.readAccountState().then((state) => state.threadFeedCursor),
      );
      expect(db.mergeThreadStates).toHaveBeenLastCalledWith(
        [snapshot(feedId)],
        feedId,
      );
    });
    const request = vi
      .fn<Parameters<typeof syncThreadFeed>[2]>()
      .mockResolvedValueOnce(page(1, 2))
      .mockImplementationOnce(async () => {
        expect(onCommitted).toHaveBeenCalledExactlyOnceWith(1, heads(1));
        return page(2, 2);
      });
    const syncing = syncThreadFeed(db, 2, request, onCommitted);
    await vi.waitFor(() => expect(db.mergeThreadStates).toHaveBeenCalledOnce());
    expect((await db.readAccountState()).threadFeedCursor).toBe(0);
    expect(onCommitted).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    release();
    expect(await syncing).toEqual({
      cursor: 2,
      states: [{ ...snapshot(2), localReadSeq: 0 }],
    });
    expect(onCommitted.mock.calls).toEqual([[1, heads(1)], [2, heads(2)]]);
    expect(await Promise.all(observedCursors)).toEqual([1, 2]);
  });

  it('completes an empty wake exactly once without fetching or writing', async () => {
    const db = storage();
    const request = vi.fn<Parameters<typeof syncThreadFeed>[2]>();
    expect(await syncThreadFeed(db, 0, request, completed)).toEqual({
      cursor: 0,
      states: [],
    });
    expect(completed).toHaveBeenCalledExactlyOnceWith(0, []);
    expect(request).not.toHaveBeenCalled();
    expect(db.mergeThreadStates).not.toHaveBeenCalled();
  });

  it('holds the storage lock from the initial cursor read through the final page commit', async () => {
    const db = storage();
    let acquire!: () => void;
    const acquired = new Promise<void>((resolve) => {
      acquire = resolve;
    });
    let locked = false;
    const lock = vi
      .spyOn(db, 'withThreadFeedLock')
      .mockImplementation(async (run) => {
        await acquired;
        locked = true;
        try {
          return await run();
        } finally {
          locked = false;
        }
      });
    db.readAccountState.mockImplementation(async () => {
      expect(locked).toBe(true);
      return accountState(0);
    });
    db.mergeThreadStates.mockImplementation(async (states) => {
      expect(locked).toBe(true);
      return { states: states.map((state) => ({ ...state, localReadSeq: 0 })), heads: [] };
    });
    const request = vi.fn(
      async ({ after, through }: { after: number; through: number }) => {
        expect(locked).toBe(true);
        return page(after + 1, through);
      },
    );

    const syncing = syncThreadFeed(db, 2, request, completed);
    expect(lock).toHaveBeenCalledOnce();
    expect(db.readAccountState).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(db.mergeThreadStates).not.toHaveBeenCalled();
    acquire();
    expect(await syncing).toMatchObject({ cursor: 2 });
    expect(db.readAccountState).toHaveBeenCalledOnce();
    expect(db.mergeThreadStates).toHaveBeenCalledTimes(2);
    expect(locked).toBe(false);
  });

  it('propagates lock acquisition failure without reading or requesting unlocked', async () => {
    const db = storage();
    vi.spyOn(db, 'withThreadFeedLock').mockRejectedValueOnce(
      new Error('lock unavailable'),
    );
    const request = vi.fn();
    await expect(syncThreadFeed(db, 1, request, completed)).rejects.toThrow(
      'lock unavailable',
    );
    expect(db.readAccountState).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(db.mergeThreadStates).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });

  it('ignores a wake already consumed by an earlier synchronization', async () => {
    const db = storage();
    const initial = vi.fn().mockResolvedValue(page(5, 5));
    await syncThreadFeed(db, 5, initial, completed);
    expect(initial).toHaveBeenCalledWith({
      after: 0,
      through: 5,
      take: 100,
      previewCount: 1,
    });
    const repeated = vi.fn();
    for (const target of [5, 4]) {
      completed.mockClear();
      db.mergeThreadStates.mockClear();
      expect(await syncThreadFeed(db, target, repeated, completed)).toEqual({
        cursor: 5,
        states: [],
      });
      expect(completed).toHaveBeenCalledExactlyOnceWith(5, []);
      expect(db.mergeThreadStates).not.toHaveBeenCalled();
    }
    expect(repeated).not.toHaveBeenCalled();
  });

  it('uses one preview on every page and shares durable progress', async () => {
    const db = storage();
    const request = vi
      .fn()
      .mockResolvedValueOnce(page(1, 2))
      .mockResolvedValueOnce(page(2, 2));
    await syncThreadFeed(db, 2, request, completed);
    expect(request.mock.calls.map(([body]) => body.previewCount)).toEqual([
      1, 1,
    ]);
    const repeated = vi.fn();
    expect(await syncThreadFeed(db, 2, repeated, completed)).toEqual({
      cursor: 2,
      states: [],
    });
    expect(repeated).not.toHaveBeenCalled();
  });

  it('owns pagination, follows the new head, and coalesces committed snapshots by thread', async () => {
    const db = storage();
    const request = vi
      .fn()
      .mockResolvedValueOnce(page(1, 2))
      .mockResolvedValueOnce(page(2, 2, 3))
      .mockResolvedValueOnce(page(3, 3));
    const result = await syncThreadFeed(db, 2, request, completed);
    expect(
      request.mock.calls.map(([body]) => [body.after, body.through]),
    ).toEqual([
      [0, 2],
      [1, 2],
      [2, 3],
    ]);
    expect(result).toEqual({
      cursor: 3,
      states: [{ ...snapshot(3), localReadSeq: 0 }],
    });
    expect((await db.readAccountState()).threadFeedCursor).toBe(3);
  });

  it('returns committed pages on failure and resumes from durable progress on the next wake', async () => {
    const db = storage();
    const request = vi
      .fn()
      .mockResolvedValueOnce(page(1, 2))
      .mockRejectedValueOnce(new Error('offline'));
    expect(await syncThreadFeed(db, 2, request, completed)).toMatchObject({
      cursor: 1,
      error: 'offline',
      states: [{ threadFeedId: 1 }],
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(completed).toHaveBeenCalledExactlyOnceWith(1, heads(1));
    const resumed = vi.fn().mockResolvedValue(page(2, 2));
    expect(await syncThreadFeed(db, 2, resumed, completed)).toMatchObject({
      cursor: 2,
    });
    expect(resumed).toHaveBeenCalledWith({
      after: 1,
      through: 2,
      take: 100,
      previewCount: 1,
    });
  });

  it('does not advance progress when the page transaction fails', async () => {
    const db = storage();
    db.mergeThreadStates.mockRejectedValueOnce(new Error('transaction failed'));
    expect(
      await syncThreadFeed(
        db,
        1,
        vi.fn().mockResolvedValue(page(1, 1)),
        completed,
      ),
    ).toEqual({ cursor: 0, states: [], error: 'transaction failed' });
    expect((await db.readAccountState()).threadFeedCursor).toBe(0);
    expect(completed).not.toHaveBeenCalled();
  });

  it('advances compacted empty pages and skips requests when already caught up', async () => {
    const db = storage();
    const request = vi.fn().mockResolvedValue(page(5, 5, 5, []));
    expect(await syncThreadFeed(db, 5, request, completed)).toEqual({
      cursor: 5,
      states: [],
    });
    await syncThreadFeed(db, 5, request, completed);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('rejects unordered snapshots before any commit', async () => {
    const db = storage();
    const request = vi
      .fn()
      .mockResolvedValue(page(2, 2, 2, [snapshot(2), snapshot(1)]));
    expect(await syncThreadFeed(db, 2, request, completed)).toMatchObject({
      cursor: 0,
      error: 'unordered thread feed page',
    });
    expect(db.mergeThreadStates).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });

  it('validates wire head author invariants before committing a page', async () => {
    const db = storage();
    const missing = { ...snapshot(1) };
    delete missing.author;
    expect(
      await syncThreadFeed(
        db,
        1,
        vi.fn().mockResolvedValue(page(1, 1, 1, [missing])),
        completed,
      ),
    ).toMatchObject({
      cursor: 0,
      error: 'Nonzero message head requires an author',
    });
    expect(db.mergeThreadStates).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();

    const extraOnZero: ThreadFeedSnapshot = {
      ...snapshot(1),
      messageEndSeq: 0,
      author: { account: 'peer', namespaceId: 0 },
    };
    expect(
      await syncThreadFeed(
        db,
        1,
        vi.fn().mockResolvedValue(page(1, 1, 1, [extraOnZero])),
        completed,
      ),
    ).toMatchObject({
      cursor: 0,
      error: 'Zero message head must omit author',
    });
    expect(db.mergeThreadStates).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });
});
