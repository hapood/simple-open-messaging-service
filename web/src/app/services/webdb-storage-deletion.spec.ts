import { deleteDB, openDB } from 'idb';
import { createMessageDeletionMarker } from '../../../../shared/message-tomb';
import type { DeletedMessageItem, Message } from './model';
import { SessionLifecycleService } from './session-lifecycle.service';
import { AppDataLifetime } from './app-data-lifetime.service';
import { prepareTestSessionCache } from './session/session-cache.test-helper';
import type { SessionCacheDescriptor } from './session/session-identity';
import { threadFeedSnapshot } from './thread-feed.test-helper';
import { syncTombstoneThread } from './tombstone-sync';
import { BrowserClientStorage } from './browser-client-storage';

const snapshot = (threadFeedId = 1) =>
  threadFeedSnapshot(42, {
    publisherNamespaceId: 3,
    profileAccount: 'alice',
    profileRev: 1,
    messageEndSeq: 10,
    threadFeedId,
  });

const message = (seq = 4): Message => ({
  threadId: 42,
  seq,
  publisherNamespaceId: 3,
  profileNamespaceId: 0,
  namespaceId: 0,
  originSeq: seq,
  creator: { account: 'alice', namespaceId: 0 },
  profileRev: 1,
  createdAt: 100,
  updatedAt: 100,
  contentType: 'PURE_TEXT',
  content: 'private body',
  isDeleted: false,
  localState: 'READY',
});

const deletion = (messageSeq = 4, deletionSeq = 8): DeletedMessageItem => ({
  threadId: 42,
  messageSeq,
  deletionSeq,
  type: 'USER_RETRACTION',
  createdAt: 200,
  updatedAt: 200,
});

describe('durable browser deletion state', () => {
  const userId = '9142';
  let storage: BrowserClientStorage;
  let session: SessionCacheDescriptor;

  beforeEach(async () => {
    storage = new BrowserClientStorage(
      () => null,
      new SessionLifecycleService(new AppDataLifetime()),
    );
    session = await prepareTestSessionCache();
    storage.bindSessionCache(session);
    await storage.openForUser(userId);
  });

  afterEach(async () => {
    await storage.closeAndDelete(userId);
  });

  const local = { kind: 'local', seq: 4 } as const;
  const remote = { kind: 'origin', namespaceId: 3, originSeq: 40 } as const;
  const syncing = { kind: 'syncing', target: remote } as const;
  const body = { ...message(), originSeq: 40 };

  it('persists terminal-only quote pages across reopen without creating coverage', async () => {
    expect(
      await storage.putCachedMessages([], { threadId: 42, outcome: syncing }),
    ).toEqual({ messages: [], target: syncing });
    await storage.putCachedMessages([], {
      threadId: 42,
      outcome: { kind: 'missing', target: local },
    });
    await storage.close();
    await storage.openExistingForUser(userId);
    expect(await storage.readQuoteTarget(42, remote)).toEqual(syncing);
    expect(
      await storage.readQuoteTarget(42, {
        kind: 'origin',
        namespaceId: 0,
        originSeq: 4,
      }),
    ).toEqual({
      kind: 'missing',
      target: { kind: 'origin', namespaceId: 0, originSeq: 4 },
    });
    expect(await storage.readQuoteTarget(43, remote)).toBeUndefined();
    expect(await storage.getMessageRanges(42)).toEqual([]);
    expect(await storage.getTombstoneCutoff(42)).toBe(0);
    expect(await storage.countCachedMessages()).toBe(0);
    await storage.putCachedMessages([], { threadId: 43, outcome: syncing });
    await storage.deleteMessagesByThread(42);
    expect(await storage.readQuoteTarget(42, remote)).toBeUndefined();
    expect(await storage.readQuoteTarget(43, remote)).toEqual(syncing);
    await storage.recreateMessageCache();
    expect(await storage.readQuoteTarget(43, remote)).toBeUndefined();
  });

  it.each(['history', 'quote'])(
    'clears stale evidence for both aliases on %s writes',
    async (source) => {
      await storage.putCachedMessages([], { threadId: 42, outcome: syncing });
      await storage.putCachedMessages([], {
        threadId: 42,
        outcome: { kind: 'missing', target: local },
      });
      if (source === 'history') {
        await storage.commitMessagePage({
          threadId: 42,
          scan: { left: 3, right: 4 },
          gaps: [],
          messages: [body],
        });
      } else {
        await storage.putCachedMessages([body]);
        expect(await storage.getMessageRanges(42)).toEqual([]);
      }
      await storage.putCachedMessages([], { threadId: 42, outcome: syncing });
      expect(await (await storage.db()).count('quoteEvidence')).toBe(0);
      for (const target of [local, remote])
        expect(await storage.readQuoteTarget(42, target)).toEqual({
          kind: 'message',
          message: body,
        });
      expect(
        await storage.readQuoteTarget(42, { ...remote, namespaceId: 0 }),
      ).toBeUndefined();
    },
  );

  it.each(['before', 'after'])(
    'resolves both tomb aliases when deletion arrives %s a quote body',
    async (order) => {
      await storage.mergeThreadStates([snapshot()]);
      if (order === 'after') await storage.putCachedMessages([body]);
      await storage.applyDeletedMessages(42, [deletion()], 8);
      if (order === 'before')
        expect(await storage.putCachedMessages([body])).toEqual({
          messages: [],
        });
      expect(
        await storage.putCachedMessages([], { threadId: 42, outcome: syncing }),
      ).toEqual({ messages: [], target: { kind: 'missing', target: remote } });
      await storage.deleteMessagesByThread(42);
      await storage.recreateMessageCache();
      await storage.close();
      await storage.openExistingForUser(userId);
      for (const target of [local, remote])
        expect(await storage.readQuoteTarget(42, target)).toEqual({
          kind: 'missing',
          target,
        });
      expect(await storage.getMessageRanges(42)).toEqual([]);
    },
  );

  it('resolves visibility denial over cached aliases and rejects syncing downgrades', async () => {
    const missing = { kind: 'missing', target: remote } as const;
    const live = { kind: 'message', message: body };
    expect(
      await storage.putCachedMessages([body], {
        threadId: 42,
        outcome: syncing,
      }),
    ).toEqual({ messages: [body], target: live });
    for (const outcome of [missing, syncing]) {
      expect(
        await storage.putCachedMessages([], { threadId: 42, outcome }),
      ).toEqual({ messages: [], target: missing });
      expect(await storage.readQuoteTarget(42, local)).toEqual({
        kind: 'missing',
        target: local,
      });
      expect(await storage.readQuoteTarget(42, remote)).toEqual(missing);
    }
    expect(await storage.getMessage(42, 4)).toEqual(body);
    await storage.putCachedMessages([body]);
    expect(await storage.readQuoteTarget(42, remote)).toEqual(live);
  });

  it('rolls back the body together with uncloneable terminal evidence', async () => {
    const outcome = {
      kind: 'missing',
      target: { kind: 'local', seq: 9 },
      extra: () => undefined,
    } as const;
    await expect(
      storage.putCachedMessages([body], { threadId: 42, outcome }),
    ).rejects.toThrow();
    expect(await storage.getMessage(42, 4)).toBeUndefined();
    expect(
      await storage.readQuoteTarget(42, { kind: 'local', seq: 9 }),
    ).toBeUndefined();
  });

  it.each([
    [3, 'openForUser'], [3, 'openExistingForUser'],
    [4, 'openForUser'], [4, 'openExistingForUser'],
  ] as const)(
    'upgrades v%s in place via %s and removes legacy message ceilings',
    async (version, open) => {
      const current = await storage.db();
      const name = current.name;
      const account = await storage.readAccountState();
      const stores = [...current.objectStoreNames].filter(
        (key) => version === 4 || key !== 'quoteEvidence',
      );
      await storage.close();
      await deleteDB(name);
      const legacy = await openDB(name, version, {
        upgrade(db) {
          for (const key of stores) {
            if (key === 'messages') {
              const messages = db.createObjectStore(key, { keyPath: ['threadId', 'seq'] });
              if (version === 4) messages.createIndex('byLocalOrigin', [
                'threadId', 'seq', 'publisherNamespaceId', 'originSeq',
              ]);
              messages.createIndex('byOrigin', [
                'threadId',
                'publisherNamespaceId',
                'originSeq',
              ]);
            } else if (key === 'messageRanges') {
              db.createObjectStore(key, {
                keyPath: ['threadId', 'left'],
              }).createIndex('byThreadRight', ['threadId', 'right']);
            } else if (key === 'threads' || key === 'threadResourceSync') {
              db.createObjectStore(key, { keyPath: 'threadId' });
            } else db.createObjectStore(key);
          }
        },
      });
      for (const [threadId, messageHead] of [[42, 1], [43, 50], [44, null]]) {
        await legacy.put('threads', { threadId, messageHead, deletedHwm: 7 });
        await legacy.put('threadResourceSync', { threadId, messageEndSeq: 38, tombstoneEndSeq: 5, groupMetaFeedEndId: '9' });
      }
      await legacy.put('messages', body);
      await legacy.put(
        'accountState',
        { ...account, stateFeedTarget: 17 },
        'account',
      );
      legacy.close();
      await storage[open](userId);
      expect((await storage.readAccountState()).stateFeedTarget).toBe(17);
      const upgraded = await storage.db();
      for (const [threadId, messageEndSeq] of [[42, 38], [43, 50], [44, 38]]) {
        expect(await upgraded.get('threads', threadId)).toEqual({ threadId, deletedHwm: 7 });
        expect(await upgraded.get('threadResourceSync', threadId)).toEqual({
          threadId, messageEndSeq, tombstoneEndSeq: 5, groupMetaFeedEndId: '9',
        });
        expect(await storage.getMessageEndSeq(threadId)).toBe(messageEndSeq);
      }
      expect(await storage.readQuoteTarget(42, remote)).toEqual({
        kind: 'message',
        message: body,
      });
    },
  );

  it('explicitly recreates an obsolete cache without migrating bodies, deletion facts, or progress', async () => {
    const name = (await storage.db()).name;
    await storage.close();
    await deleteDB(name);
    const legacy = await openDB(name, 2, {
      upgrade(db) {
        db.createObjectStore('threads', { keyPath: 'threadId' });
        db.createObjectStore('messages', { keyPath: ['threadId', 'seq'] });
        db.createObjectStore('messageDeletions', {
          keyPath: ['threadId', 'seq'],
        });
      },
    });
    await legacy.put('threads', { threadId: 42, deletedHwm: 7 });
    await legacy.put('messages', { ...message(40), isDeleted: true });
    await legacy.put('messageDeletions', {
      threadId: 42,
      seq: 40,
      type: 'USER_RETRACTION',
    });
    legacy.close();

    await storage.recreateForUser(userId);
    const db = await storage.db();
    expect([...db.objectStoreNames]).not.toContain('messageDeletions');
    expect(await db.getAll('threads')).toEqual([]);
    expect(await db.getAll('messages')).toEqual([]);
    expect(await db.getAll('threadResourceSync')).toEqual([]);
    await expect(storage.getDeletedHwm(42)).rejects.toThrow(
      'missing required deleted-message HWM',
    );
    await storage.mergeThreadStates([snapshot()]);
    expect(await storage.getDeletedHwm(42)).toBe(0);
    expect(await db.get('messages', [42, 40])).toBeUndefined();
  });

  it('advances history demand from the feed without claiming cached coverage or regressing on a late page', async () => {
    await storage.mergeThreadStates([{ ...snapshot(), messageEndSeq: 1 }], 1);
    const page = {
      threadId: 42, scan: { left: 0, right: 1 }, messages: [message(1)], gaps: [], messageEndSeq: 1,
    };
    await storage.commitMessagePage(page);
    await storage.mergeThreadStates([{ ...snapshot(2), messageEndSeq: 38 }], 2);
    await storage.commitMessagePage(page);
    await storage.close();
    await storage.openExistingForUser(userId);
    expect(await storage.getMessageEndSeq(42)).toBe(38);
    expect(await storage.getMessageRanges(42)).toEqual([
      { threadId: 42, left: 0, right: 1, state: 'LOCAL_COVERED' },
    ]);
  });

  it.each([0, 7])(
    'initializes applied deletion progress at zero independently of resource target %s',
    async (end) => {
      const applyTarget = (tombstoneEndSeq: number, feedId: number) =>
        storage.applyStateFeedPage(
          [
            {
              feedId,
              type: 'THREAD_TOMB_HEAD',
              body: { threadId: 42, tombstoneEndSeq },
            },
          ],
          feedId,
        );
      // Resource heads can arrive before the conversation projection.
      await applyTarget(end, 1);
      await storage.mergeThreadStates([snapshot()], 1);
      expect(await storage.getDeletedHwm(42)).toBe(0);
      expect(await storage.getMessageEndSeq(42)).toBe(10);
      const db = await storage.db();
      expect(await db.get('threads', 42)).toMatchObject({
        deletedHwm: 0,
      });
      expect(await db.get('threadResourceSync', 42)).toMatchObject({
        tombstoneEndSeq: end,
      });
      const request = vi.fn();
      expect(await syncTombstoneThread(storage, request, 42, end)).toEqual([]);
      expect(request).not.toHaveBeenCalled();
      expect(await storage.getDeletedHwm(42)).toBe(0);

      await applyTarget(12, 2);
      await storage.mergeThreadStates([snapshot(2)], 2);
      expect(await storage.getDeletedHwm(42)).toBe(0);
      await storage.applyDeletedMessages(42, [deletion()], 8);
      await applyTarget(15, 3);
      await storage.mergeThreadStates([snapshot(3)], 3);
      await storage.mergeThreadStates([snapshot()], 1);
      await storage.advanceThreadRead(42, 5);
      await storage.applyDeletedMessages(42, [], 2);
      await storage.close();
      await storage.openExistingForUser(userId);
      expect(await storage.getDeletedHwm(42)).toBe(8);
      expect(await storage.getMessageEndSeq(42)).toBe(10);
      const reopened = await storage.db();
      expect(await reopened.get('threads', 42)).toMatchObject({
        deletedHwm: 8,
        localReadSeq: 5,
      });
      expect(await reopened.get('threads', 42)).not.toHaveProperty(
        'tombstoneEndSeq',
      );
      expect(await reopened.get('threadResourceSync', 42)).toMatchObject({
        tombstoneEndSeq: 15,
      });
    },
  );

  it('rejects missing thread progress without fabricating a thread or tomb', async () => {
    await expect(storage.getDeletedHwm(42)).rejects.toThrow(
      'missing required deleted-message HWM',
    );
    await expect(storage.getMessageEndSeq(42)).rejects.toThrow('missing thread');
    await expect(
      storage.applyDeletedMessages(42, [deletion()], 8),
    ).rejects.toThrow('missing required deleted-message HWM');
    const request = vi.fn();
    await expect(syncTombstoneThread(storage, request, 42, 0)).rejects.toThrow(
      'missing required deleted-message HWM',
    );
    expect(request).not.toHaveBeenCalled();
    expect(await (await storage.db()).get('threads', 42)).toBeUndefined();
    expect(await (await storage.db()).get('messages', [42, 4])).toBeUndefined();
  });

  it('rejects a missing persisted HWM rather than repairing it from a later feed end', async () => {
    await storage.mergeThreadStates([snapshot()], 1);
    const db = await storage.db();
    const row = (await db.get('threads', 42))!;
    // Deliberate corruption: current rows require this field, even when it is zero.
    const corrupted = { ...row };
    Reflect.deleteProperty(corrupted, 'deletedHwm');
    await db.put('threads', corrupted);
    await expect(storage.getDeletedHwm(42)).rejects.toThrow(
      'missing required deleted-message HWM',
    );
    await expect(
      storage.applyDeletedMessages(42, [deletion()], 8),
    ).rejects.toThrow('missing required deleted-message HWM');
    await expect(storage.mergeThreadStates([snapshot(2)], 2)).rejects.toThrow(
      'missing required deleted-message HWM',
    );
    expect(await db.get('threads', 42)).toEqual(corrupted);
    expect((await storage.readAccountState()).threadFeedCursor).toBe(1);
    expect(await (await storage.db()).get('messages', [42, 4])).toBeUndefined();
  });

  it.each(['thread', 'database'] as const)(
    'preserves cursors and feed/history tomb guards after %s cache eviction',
    async (kind) => {
      await storage.mergeThreadStates([snapshot()], 1);
      await storage.commitMessagePage({
        threadId: 42,
        scan: { left: 3, right: 6 },
        messages: [message(), message(6)],
        gaps: [],
        messageEndSeq: 10,
      });
      await storage.applyDeletedMessages(
        42,
        [{ ...deletion(5, 7), type: 'MODERATION_REMOVAL' }, deletion()],
        8,
      );
      if (kind === 'thread') await storage.deleteMessagesByThread(42);
      else await storage.recreateMessageCache();
      expect(await storage.queryCachedMessages(42, 'asc', 10)).toEqual([]);
      expect(
        await storage.countUnreadMessageSlots(42, 0, 10, {
          account: 'me',
          namespaceId: 0,
        }),
      ).toBe(0);
      expect(await storage.getMessageRanges(42)).toEqual([]);
      expect(await storage.getMessageEndSeq(42)).toBe(10);
      expect(await storage.getDeletedHwm(42)).toBe(8);
      expect(await (await storage.db()).getAll('messages')).toEqual([
        createMessageDeletionMarker(42, 4, 'USER_RETRACTION'),
        createMessageDeletionMarker(42, 5, 'MODERATION_REMOVAL'),
      ]);
      await storage.close();
      await storage.openExistingForUser(userId);
      await storage.putCachedMessages([message(), message(5)]);
      const committed = await storage.commitMessagePage({
        threadId: 42,
        scan: { left: 3, right: 6 },
        messages: [message(), message(5), message(6)],
        gaps: [],
        messageEndSeq: 6,
      });
      expect(committed.messages).toEqual([message(6)]);
      expect(await storage.getMessage(42, 4)).toBeUndefined();
      expect(
        await storage.readQuoteTarget(42, {
          kind: 'origin',
          namespaceId: 3,
          originSeq: 5,
        }),
      ).toEqual({
        kind: 'missing',
        target: { kind: 'origin', namespaceId: 3, originSeq: 5 },
      });
      expect(await storage.getNewestMessages([42])).toEqual([message(6)]);
      expect(await storage.getMessageEndSeq(42)).toBe(10);
      expect(await storage.getDeletedHwm(42)).toBe(8);
    },
  );

  it.each(['live-first', 'tomb-first'] as const)(
    'serializes %s commits across independent database owners',
    async (order) => {
      await storage.mergeThreadStates([snapshot()]);
      const background = new BrowserClientStorage(
        () => null,
        new SessionLifecycleService(new AppDataLifetime()),
      );
      background.bindSessionCache(session);
      await background.openExistingForUser(userId);
      const lock = vi.spyOn(navigator.locks, 'request');
      const live = () =>
        storage.commitMessagePage({
          threadId: 42,
          scan: { left: 3, right: 4 },
          messages: [message()],
          gaps: [],
          messageEndSeq: 10,
        });
      const tomb = () => background.applyDeletedMessages(42, [deletion()], 8);
      try {
        await Promise.all(
          order === 'live-first' ? [live(), tomb()] : [tomb(), live()],
        );
        expect(lock.mock.calls.map(([name]) => name)).toEqual([
          `soms-message-commit-${userId}-42`,
          `soms-message-commit-${userId}-42`,
        ]);
        expect(await storage.getDeletedHwm(42)).toBe(8);
        expect(await background.getMessageEndSeq(42)).toBe(10);
        expect(await storage.getMessage(42, 4)).toBeUndefined();
        expect(await storage.queryCachedMessages(42, 'asc', 10)).toEqual([]);
        expect(await (await storage.db()).get('messages', [42, 4])).toEqual({
          threadId: 42,
          seq: 4,
          contentType: 'TOMB',
          isDeleted: true,
          deletionType: 'USER_RETRACTION',
        });
      } finally {
        lock.mockRestore();
        await background.close();
      }
    },
  );

  it('skips deletion markers before ordering, anchors, limits, and unread counting', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.applyDeletedMessages(
      42,
      [
        deletion(2, 1),
        deletion(3, 2),
        deletion(4, 3),
        { ...deletion(6, 4), type: 'MODERATION_REMOVAL' },
      ],
      8,
    );
    await storage.recreateMessageCache();
    await storage.putCachedMessages([message(1), message(5), message(7)]);
    expect(
      (await storage.queryCachedMessages(42, 'asc', 3)).map((row) => row.seq),
    ).toEqual([1, 5, 7]);
    expect(
      (await storage.queryCachedMessages(42, 'desc', 3)).map((row) => row.seq),
    ).toEqual([7, 5, 1]);
    expect(
      (await storage.queryCachedMessages(42, 'asc', 2, 2)).map(
        (row) => row.seq,
      ),
    ).toEqual([5, 7]);
    expect(
      (await storage.queryCachedMessages(42, 'desc', 2, 6)).map(
        (row) => row.seq,
      ),
    ).toEqual([5, 1]);
    expect(
      await storage.countUnreadMessageSlots(42, 1, 6, {
        account: 'me',
        namespaceId: 0,
      }),
    ).toBe(1);
    expect(
      await storage.countUnreadMessageSlots(99, 0, 10, {
        account: 'me',
        namespaceId: 0,
      }),
    ).toBe(0);
  });

  it('skips invisible markers across multiple bounded batches without consuming take', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.applyDeletedMessages(
      42,
      Array.from({ length: 120 }, (_, i) => deletion(i * 2 + 2, i + 1)),
      250,
    );
    await storage.recreateMessageCache();
    await storage.putCachedMessages(
      Array.from({ length: 240 }, (_, i) => message(i + 1)),
    );
    const cursorContinue = vi.spyOn(IDBCursor.prototype, 'continue');
    const bulkRead = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    const rows = await storage.queryCachedMessages(42, 'desc', 240);
    // Timeline reads must transfer bounded batches, not round-trip every slot.
    expect(cursorContinue).not.toHaveBeenCalled();
    expect(bulkRead).toHaveBeenCalled();
    expect(bulkRead.mock.calls.every(([, count]) => count === 100)).toBe(true);
    cursorContinue.mockRestore();
    bulkRead.mockRestore();
    expect(rows.map((row) => row.seq)).toEqual(
      Array.from({ length: 120 }, (_, i) => 239 - i * 2),
    );
    expect(rows.filter((row) => row.isDeleted)).toHaveLength(0);
    for (const take of [99, 100, 101]) {
      expect(
        (await storage.queryCachedMessages(42, 'desc', take, 201)).map(
          (row) => row.seq,
        ),
      ).toEqual(
        Array.from({ length: Math.min(take, 100) }, (_, i) => 199 - i * 2),
      );
      expect(
        (await storage.queryCachedMessages(42, 'asc', take, 40)).map(
          (row) => row.seq,
        ),
      ).toEqual(
        Array.from({ length: Math.min(take, 100) }, (_, i) => 41 + i * 2),
      );
    }
    expect(
      await storage.countUnreadMessageSlots(42, 0, 240, {
        account: 'me',
        namespaceId: 0,
      }),
    ).toBe(120);
    await storage.recreateMessageCache();
    expect(
      (await storage.queryCachedMessages(42, 'asc', 120)).map((row) => row.seq),
    ).toEqual([]);
    expect(
      await storage.countUnreadMessageSlots(42, 0, 240, {
        account: 'me',
        namespaceId: 0,
      }),
    ).toBe(0);
  });

  it('keeps the first body for repeated identities and applies deletion batches in order', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.putCachedMessages([message(1), message(2)]);
    await storage.putCachedMessages([
      { ...message(1), updatedAt: 300 },
      { ...message(2), content: 'latest body' },
    ]);
    await storage.applyDeletedMessages(
      42,
      [deletion(1, 1), { ...deletion(1, 2), type: 'MODERATION_REMOVAL' }],
      2,
    );
    expect(await storage.queryCachedMessages(42, 'asc', 10)).toEqual([
      message(2),
    ]);
    expect(await (await storage.db()).get('messages', [42, 1])).toEqual(
      createMessageDeletionMarker(42, 1, 'MODERATION_REMOVAL'),
    );
    await storage.applyDeletedMessages(
      42,
      [deletion(2, 3), { ...deletion(2, 4), type: 'MODERATION_REMOVAL' }],
      4,
    );
    await storage.recreateMessageCache();
    expect(await storage.queryCachedMessages(42, 'desc', 10)).toEqual([]);
    expect(await storage.getDeletedHwm(42)).toBe(4);
  });

  it.each(['caller', 'close'] as const)(
    'cancels a queued cross-context commit on %s without waiting for the external holder',
    async (kind) => {
      await storage.mergeThreadStates([snapshot()]);
      const name = `soms-message-commit-${userId}-42`;
      let release!: () => void;
      let acquired!: () => void;
      const entered = new Promise<void>((resolve) => (acquired = resolve));
      const held = navigator.locks.request(name, async () => {
        acquired();
        await new Promise<void>((resolve) => (release = resolve));
      });
      await entered;
      const caller = new AbortController();
      const request = vi.spyOn(navigator.locks, 'request');
      try {
        const pending = storage.commitMessagePage(
          {
            threadId: 42,
            scan: { left: 3, right: 4 },
            messages: [message()],
            gaps: [],
            messageEndSeq: 10,
          },
          caller.signal,
        );
        const rejected = expect(pending).rejects.toThrow();
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        if (kind === 'caller') caller.abort();
        else await storage.close();
        await rejected;
        if (kind === 'close') await storage.openExistingForUser(userId);
        expect(await storage.getMessageEndSeq(42)).toBe(10);
        expect(await storage.getMessage(42, 4)).toBeUndefined();
        expect(await storage.getMessageRanges(42)).toEqual([]);
      } finally {
        request.mockRestore();
        release();
        await held;
      }
    },
  );

  it('evicts committed bodies without retiring a queued account commit', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.putCachedMessages([message(6)]);
    let release!: () => void;
    let acquired!: () => void;
    const entered = new Promise<void>((resolve) => (acquired = resolve));
    const held = navigator.locks.request(
      `soms-message-commit-${userId}-42`,
      async () => {
        acquired();
        await new Promise<void>((resolve) => (release = resolve));
      },
    );
    await entered;
    const pending = storage.commitMessagePage({
      threadId: 42,
      scan: { left: 3, right: 4 },
      messages: [message()],
      gaps: [],
    });
    try {
      await storage.recreateMessageCache();
      expect(await storage.getMessage(42, 6)).toBeUndefined();
      expect(storage.ready()).toBe(true);
    } finally {
      release();
      await held;
      await pending;
    }
    expect(await storage.getMessage(42, 4)).toEqual(message());
  });

  it('revalidates cancellation inside the lock callback before any commit', async () => {
    await storage.mergeThreadStates([snapshot()]);
    const caller = new AbortController();
    const request = vi
      .spyOn(navigator.locks, 'request')
      .mockImplementationOnce(async (_name, _options, callback) => {
        caller.abort();
        return callback!(null);
      });
    try {
      await expect(
        storage.commitMessagePage(
          {
            threadId: 42,
            scan: { left: 3, right: 4 },
            messages: [message()],
            gaps: [],
            messageEndSeq: 10,
          },
          caller.signal,
        ),
      ).rejects.toThrow('message cache lifetime expired');
      expect(await storage.getMessageEndSeq(42)).toBe(10);
      expect(await storage.getMessageRanges(42)).toEqual([]);
    } finally {
      request.mockRestore();
    }
  });

  it.each(['tomb', 'HWM'] as const)(
    'rolls back all stubs and HWM together when a %s write fails',
    async (failure) => {
      await storage.mergeThreadStates([snapshot()]);
      await storage.putCachedMessages([message()]);
      const original = IDBObjectStore.prototype.put;
      const put = vi
        .spyOn(IDBObjectStore.prototype, 'put')
        .mockImplementation(function (this: IDBObjectStore, ...args) {
          if (
            (failure === 'HWM' && this.name === 'threads') ||
            (failure === 'tomb' &&
              this.name === 'messages' &&
              args[0].seq === 5)
          )
            throw new Error('injected write failure');
          return original.apply(this, args);
        });
      try {
        await expect(
          storage.applyDeletedMessages(42, [deletion(), deletion(5)], 8),
        ).rejects.toThrow('injected write failure');
      } finally {
        put.mockRestore();
      }
      expect(await storage.getDeletedHwm(42)).toBe(0);
      expect(await storage.getMessage(42, 4)).toEqual(message());
      expect(
        await (await storage.db()).get('messages', [42, 5]),
      ).toBeUndefined();
    },
  );

  it('filters current local coverage before slot reads but accepts both server gap states', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.commitMessagePage({
      threadId: 42,
      scan: { left: 0, right: 4 },
      messages: [message(1)],
      gaps: [
        { left: 1, right: 2, state: 'SERVER_PENDING' },
        { left: 2, right: 3, state: 'SERVER_UNAVAILABLE' },
      ],
    });
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    await storage.putCachedMessages([
      message(1),
      message(2),
      message(3),
      message(4),
      message(5),
    ]);
    const messageKeys = get.mock.calls
      .filter(
        (_, index) =>
          (get.mock.contexts[index] as IDBObjectStore).name === 'messages',
      )
      .map(([key]) => key);
    expect(messageKeys).toEqual([
      [42, 2],
      [42, 3],
      [42, 5],
      // Return persisted slots and reconcile aliases even for covered tombs.
      [42, 1],
      [42, 2],
      [42, 3],
      [42, 4],
      [42, 5],
    ]);
    get.mockRestore();
    expect(await storage.getMessage(42, 4)).toBeUndefined();
    expect(
      (await storage.queryCachedMessages(42, 'asc', 10)).map((row) => row.seq),
    ).toEqual([1, 2, 3, 5]);
    expect(
      (await storage.getMessageRanges(42)).map((range) => range.state),
    ).toEqual([
      'LOCAL_COVERED',
      'SERVER_PENDING',
      'SERVER_UNAVAILABLE',
      'LOCAL_COVERED',
    ]);
    const committed = await storage.commitMessagePage({
      threadId: 42,
      scan: { left: 0, right: 5 },
      messages: [1, 2, 3, 4, 5].map((seq) => ({
        ...message(seq),
        content: 'later',
      })),
      gaps: [],
    });
    // Filling server gaps must not rewrite bodies already inserted in those slots.
    expect(committed.messages).toEqual([1, 2, 3, 5].map((seq) => message(seq)));
    expect((await storage.getMessage(42, 1))?.content).toBe('private body');
    expect((await storage.getMessage(42, 3))?.content).toBe('private body');
    expect(await storage.getMessage(42, 4)).toBeUndefined();
    expect(await storage.getMessageRanges(42)).toEqual([
      { threadId: 42, left: 0, right: 5, state: 'LOCAL_COVERED' },
    ]);
  });

  it('returns only persisted input message slots, not other cached rows in the scan', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.putCachedMessages([message(3), message(6)]);
    const committed = await storage.commitMessagePage({
      threadId: 42,
      scan: { left: 2, right: 7 },
      messages: [message(7)],
      gaps: [],
    });
    expect(committed.messages).toEqual([message(7)]);
    expect(committed.ranges).toEqual(await storage.getMessageRanges(42));
    expect(
      await storage.commitMessagePage({
        threadId: 42,
        scan: null,
        messages: [],
        gaps: [],
      }),
    ).toEqual({ messages: [], ranges: committed.ranges });
  });

  it('returns zero rows for an empty committed page', async () => {
    await storage.mergeThreadStates([snapshot()]);
    const committed = await storage.commitMessagePage({
      threadId: 42,
      scan: { left: 0, right: 2 },
      messages: [],
      gaps: [],
    });
    expect(committed.messages).toEqual([]);
    expect(committed.ranges).toEqual([
      { threadId: 42, left: 0, right: 2, state: 'LOCAL_COVERED' },
    ]);
  });

  it('validates raw rows before filtering and rolls back bodies, ranges, and head on failure', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.commitMessagePage({
      threadId: 42,
      scan: { left: 0, right: 4 },
      messages: [],
      gaps: [],
      messageEndSeq: 4,
    });
    await expect(
      storage.commitMessagePage({
        threadId: 42,
        scan: { left: 0, right: 4 },
        messages: [message(4), message(4)],
        gaps: [],
        messageEndSeq: 10,
      }),
    ).rejects.toThrow('duplicate');
    expect(await storage.getMessageEndSeq(42)).toBe(10);
    const original = IDBObjectStore.prototype.put;
    const put = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(function (this: IDBObjectStore, ...args) {
        if (this.name === 'messageRanges')
          throw new Error('injected range failure');
        return original.apply(this, args);
      });
    try {
      await expect(
        storage.commitMessagePage({
          threadId: 42,
          scan: { left: 4, right: 5 },
          messages: [message(5)],
          gaps: [],
          messageEndSeq: 10,
        }),
      ).rejects.toThrow('injected range failure');
    } finally {
      put.mockRestore();
    }
    expect(await storage.getMessage(42, 5)).toBeUndefined();
    expect(await storage.getMessageEndSeq(42)).toBe(10);
    expect(await storage.getMessageRanges(42)).toEqual([
      { threadId: 42, left: 0, right: 4, state: 'LOCAL_COVERED' },
    ]);
  });

  it('preserves live slots and exact tomb reasons across reopen', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.putCachedMessages([message(1), message(2), message(3)]);
    await storage.applyDeletedMessages(
      42,
      [deletion(2, 1), { ...deletion(3, 2), type: 'MODERATION_REMOVAL' }],
      2,
    );
    await storage.close();
    await storage.openExistingForUser(userId);
    expect(await (await storage.db()).getAll('messages')).toEqual([
      message(1),
      createMessageDeletionMarker(42, 2, 'USER_RETRACTION'),
      createMessageDeletionMarker(42, 3, 'MODERATION_REMOVAL'),
    ]);
    expect(await storage.countCachedMessages()).toBe(1);
    expect(await storage.queryCachedMessages(42, 'asc', 10)).toEqual([
      message(1),
    ]);
  });

  it('stores coordinate-only tombs for absent and cached bodies without reading private content', async () => {
    await storage.mergeThreadStates([snapshot()]);
    await storage.putCachedMessages([message()]);
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    try {
      await storage.applyDeletedMessages(42, [deletion(), deletion(5)], 8);
      expect(
        get.mock.contexts.map((store) => (store as IDBObjectStore).name),
      ).toEqual(['threads']);
    } finally {
      get.mockRestore();
    }
    expect(await storage.countCachedMessages()).toBe(0);
    const db = await storage.db();
    for (const seq of [4, 5]) {
      expect(await db.get('messages', [42, seq])).toEqual({
        threadId: 42,
        seq,
        contentType: 'TOMB',
        isDeleted: true,
        deletionType: 'USER_RETRACTION',
      });
    }
    expect(await storage.getDeletedHwm(42)).toBe(8);
    expect(await storage.getTombstoneCutoff(42)).toBe(5);
    await storage.putCachedMessages([message(20)]);
    // Neither the tuple's messageEndSeq=10 nor the deletion fact limits this maximum.
    expect(await storage.getTombstoneCutoff(42)).toBe(20);
    await storage.deleteMessagesByThread(42);
    expect(await storage.getTombstoneCutoff(42)).toBe(5);
    expect(await db.getAll('messages')).toEqual([
      createMessageDeletionMarker(42, 4, 'USER_RETRACTION'),
      createMessageDeletionMarker(42, 5, 'USER_RETRACTION'),
    ]);
  });
});
