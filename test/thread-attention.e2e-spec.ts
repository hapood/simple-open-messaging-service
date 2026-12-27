import { MessageVisibilityService } from '../src/message/message-visibility.service.js';
import { localIdentityDomain } from './support/local-domain.js';
import { withMessageDigest } from './support/message-fixture.js';
import {
  beforeAll,
  afterAll,
  beforeEach,
  describe,
  it,
  expect,
  vi,
} from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { lockAccountFeedAllocatorsInTx } from '../src/common/locks/account-feed-allocator-lock.js';
import { ClientStateFeedService } from '../src/client-state-feed/client-state-feed.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  account,
  accountThreadState,
  groupAccount,
  groupMeta,
  groupMetaMemberFeed,
  relationshipIntent,
  messageThread,
  message,
  durableTask,
  deletedMessage,
  relationshipPair,
} from '../src/database/schema.js';
import { ThreadFeedService } from '../src/message/thread-feed.service.js';
import { DurableTaskStoreService } from '../src/durable-task/durable-task-store.service.js';
import { ThreadPreviewService } from '../src/message/thread-preview.service.js';
import { ThreadHistoryService } from '../src/message/thread-history.service.js';
import { ThreadFeedHeadWriter } from '../src/message/thread-feed-head.writer.js';
import { requireThreadContentLockInTx } from '../src/common/locks/thread-content-lock.js';
import { ThreadFanoutProgressService } from '../src/message/thread-fanout-progress.service.js';
import { enqueueThreadFanoutInTx } from '../src/message/thread-fanout-task.js';
import { ThreadReadPositionService } from '../src/message/thread-read-position.service.js';
import { truncateTablesForTest } from './support/truncate';

describe('transactional thread attention', () => {
  const db = new DatabaseService();
  const service = new ThreadFeedService(db);
  const readPositions = new ThreadReadPositionService(db, {
    onThreadFeedUpdated: vi.fn(),
  } as never);
  Object.assign(readPositions, {
    push: { enqueueForMessage: vi.fn().mockResolvedValue(undefined) },
  });
  const tasks = new DurableTaskStoreService(db);
  let userId: number;
  let threadId: number;
  beforeAll(() => db.onModuleInit());
  afterAll(() => db.onApplicationShutdown());
  beforeEach(async () => {
    await truncateTablesForTest(
      db.pool,
      'TRUNCATE "Account", "MessageThread", "DurableTask" RESTART IDENTITY CASCADE',
    );
    const [owner] = await db.db
      .insert(account)
      .values({ account: 'reader' })
      .returning();
    userId = owner.id;
    const [thread] = await db.db
      .insert(messageThread)
      .values({ type: 'P2P', curSeq: 2000, updatedAt: new Date() })
      .returning();
    threadId = thread.id;
    await db.db.insert(relationshipPair).values({
      kind: 'P2P',
      active: true,
      threadId,
      endpointAType: 'USER',
      endpointAAccount: 'peer',
      endpointANamespaceId: 0,
      endpointBType: 'USER',
      endpointBAccount: 'reader',
      endpointBNamespaceId: 0,
      updatedAt: new Date(),
    });
    await db.db
      .insert(accountThreadState)
      .values({ accountId: userId, threadId, updatedAt: new Date() });
    const previews = new ThreadPreviewService(db);
    Object.assign(service, { previews, sse: { onThreadFeedUpdated: vi.fn() } });
  });
  const state = async () =>
    (await db.db.query.accountThreadState.findFirst({
      where: eq(accountThreadState.accountId, userId),
    }))!;

  it('skips blocked content heads while advancing fanout progress, then publishes after unblock', async () => {
    const target = { threadId, messageEndSeq: 10 };
    const taskId = await db.db.transaction(async (tx) => {
      const lock = await requireThreadContentLockInTx(tx, threadId);
      return enqueueThreadFanoutInTx(tx, lock, target);
    });
    await tasks.claim(taskId);
    // The recipient was selected before block committed. Projection must recheck
    // the current state even when that stale audience still includes the account.
    await db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      await tx
        .update(accountThreadState)
        .set({ blocked: true })
        .where(eq(accountThreadState.accountId, userId));
    });
    const blocked = await state();
    const progress = new ThreadFanoutProgressService(
      db,
      new MessageVisibilityService(db),
      new ClientStateFeedService(db, {} as never, {} as never),
    );
    await progress.projectActiveAccount(taskId, target, userId);
    expect(await state()).toMatchObject({
      messageEndSeq: 0,
      threadFeedId: blocked.threadFeedId,
    });
    expect(await progress.read(taskId)).toEqual({
      phase: 'FEED',
      afterAccountId: userId,
    });
    await db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      await tx
        .update(accountThreadState)
        .set({ blocked: false })
        .where(eq(accountThreadState.accountId, userId));
    });
    await progress.projectActiveAccount(taskId, target, userId);
    expect(await state()).toMatchObject(target);
    expect((await state()).threadFeedId).toBeGreaterThan(blocked.threadFeedId);
  });

  it('publishes block and lifecycle changes in complete thread snapshots with no unread', async () => {
    const initial = await state();
    expect(initial.unreadCount).toBe(0);
    const first = await service.queryThreadFeedDelta(userId, { after: 0 });
    expect(first.items[0]).toMatchObject({
      threadId,
      type: 'P2P',
      blocked: false,
      conversationState: 'ACTIVE',
    });

    await db.db
      .update(accountThreadState)
      .set({ blocked: true })
      .where(eq(accountThreadState.accountId, userId));
    const blocked = await state();
    expect(blocked.unreadCount).toBe(0);
    expect(blocked.threadFeedId).toBeGreaterThan(initial.threadFeedId);
    expect(
      (
        await service.queryThreadFeedDelta(userId, {
          after: initial.threadFeedId,
        })
      ).items[0],
    ).toMatchObject({ blocked: true, unreadCount: 0 });

    await db.db
      .update(relationshipPair)
      .set({ active: false })
      .where(eq(relationshipPair.threadId, threadId));
    const revoked = await state();
    expect(revoked.threadFeedId).toBeGreaterThan(blocked.threadFeedId);
    expect(
      (
        await service.queryThreadFeedDelta(userId, {
          after: blocked.threadFeedId,
        })
      ).items[0],
    ).toMatchObject({
      conversationState: 'READ_ONLY',
      blocked: true,
    });
  });

  it('ignores group intents for avatar revisions and advances only from group meta', async () => {
    const [control] = await db.db
      .insert(groupAccount)
      .values({ account: '!avatar-seed' })
      .returning();
    const [group] = await db.db
      .insert(messageThread)
      .values({
        type: 'GROUP',
        groupAccount: control.account,
        groupAccountId: control.id,
        updatedAt: new Date(),
      })
      .returning();
    const [pair] = await db.db
      .insert(relationshipPair)
      .values({
        kind: 'GROUP_MEMBER',
        threadId: group.id,
        active: false,
        endpointAType: 'GROUP',
        endpointAAccount: control.account,
        endpointANamespaceId: 0,
        endpointBType: 'USER',
        endpointBAccount: 'reader',
        endpointBNamespaceId: 0,
      })
      .returning();
    await db.db.insert(relationshipIntent).values({
      authorAccount: control.account,
      authorNamespaceId: 0,
      profileNamespaceId: 0,
      receiverAccount: 'reader',
      receiverNamespaceId: 0,
      status: 'ACCEPTED',
      profileRev: 99,
      messageEndSeq: 0,
      tombstoneEndSeq: 0,
      statusChangedAt: new Date(),
      expiresAt: null,
    });
    await db.db
      .insert(accountThreadState)
      .values({ accountId: userId, threadId: group.id });
    await db.db
      .update(relationshipPair)
      .set({ active: true, established: true })
      .where(eq(relationshipPair.id, pair.id));
    const initial = await db.db.query.accountThreadState.findFirst({
      where: eq(accountThreadState.threadId, group.id),
    });
    expect(initial?.threadProfileRev).toBe(0);
    expect(
      (await service.queryThreadFeedDelta(userId, { after: 0 })).items.find(
        (item) => item.threadId === group.id,
      ),
    ).toMatchObject({
      type: 'GROUP',
      profileAccount: control.account,
      profileRev: 0,
    });

    await db.db
      .insert(groupMeta)
      .values({ threadId: group.id, metaEndId: 1, profileRev: 3 });
    await db.db.insert(groupMetaMemberFeed).values({
      threadId: group.id,
      feedId: 1,
      operation: 'GROUP_PROFILE',
      body: {
        account: control.account,
        namespaceId: 0,
        profileRev: 3,
      },
    });
    await db.db.transaction((tx) =>
      ThreadFeedHeadWriter.advanceGroupProfileInTx(tx, {
        threadId: group.id,
        userIds: [userId],
        profileRev: 3,
        profileSourceId: 1,
      }),
    );
    const updated = await db.db.query.accountThreadState.findFirst({
      where: eq(accountThreadState.threadId, group.id),
    });
    expect(updated?.threadProfileRev).toBe(3);
    expect(updated?.profileSourceId).toBe(1);
    expect(updated!.threadFeedId).toBeGreaterThan(initial!.threadFeedId);
    expect(
      (
        await service.queryThreadFeedDelta(userId, {
          after: initial!.threadFeedId,
        })
      ).items.find((item) => item.threadId === group.id),
    ).toMatchObject({
      profileAccount: control.account,
      profileRev: 3,
    });
    await db.db
      .update(groupMeta)
      .set({ metaEndId: 2, profileRev: 1 })
      .where(eq(groupMeta.threadId, group.id));
    await db.db
      .update(groupMetaMemberFeed)
      .set({
        feedId: 2,
        body: { account: control.account, namespaceId: 0, profileRev: 1 },
      })
      .where(eq(groupMetaMemberFeed.threadId, group.id));
    await db.db.transaction((tx) =>
      ThreadFeedHeadWriter.reconcileGroupProfileInTx(tx, {
        threadId: group.id,
        userIds: [userId],
      }),
    );
    expect(
      await db.db.query.accountThreadState.findFirst({
        where: eq(accountThreadState.threadId, group.id),
      }),
    ).toMatchObject({
      threadProfileRev: 1,
      profileSourceId: 2,
    });
  });

  it('takes the latest counterpart message revision rather than the maximum revision', async () => {
    await put(1, 'older profile', { profileRev: 7 });
    await put(2, 'newer message', { profileRev: 5 });
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      messageEndSeq: 2,
      threadProfileRev: 5,
      profileSourceId: 2,
    });
    await put(3, 'same profile', { profileRev: 5 });
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      messageEndSeq: 3,
      threadProfileRev: 5,
      profileSourceId: 2,
    });
    await put(4, 'different profile', { profileRev: 4 });
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      threadProfileRev: 4,
      profileSourceId: 4,
    });
  });

  it('publishes heads through the same feed even when unread stays zero', async () => {
    // A self-authored head advances the feed without adding unread attention.
    await put(10, 'published head', { creatorAccount: 'reader' });
    const before = await state();
    const target = { threadId, messageEndSeq: 10 };
    await db.db.transaction((tx) =>
      ThreadFeedHeadWriter.advanceInTx(tx, userId, target),
    );
    const published = await state();
    expect(published.unreadCount).toBe(0);
    expect(published.threadFeedId).toBeGreaterThan(before.threadFeedId);
    expect(published).toMatchObject(target);
    const page = await service.queryThreadFeedDelta(userId, {
      after: before.threadFeedId,
    });
    expect(page.items).toEqual([
      expect.objectContaining({
        ...target,
        unreadCount: 0,
        author: { account: 'reader', namespaceId: 0 },
      }),
    ]);
    await db.db.transaction((tx) =>
      ThreadFeedHeadWriter.advanceInTx(tx, userId, target),
    );
    expect((await state()).threadFeedId).toBe(published.threadFeedId);
    // Thread attention belongs solely to the thread feed, not the personal
    // request-head feed. Publishing thread heads must not allocate either a
    // row or a head in ClientStateFeed.
    expect(await db.db.query.clientStateFeed.findMany()).toEqual([]);
    const personalHead = await db.db.query.account.findFirst({
      where: eq(account.id, userId),
      columns: { clientStateFeedEndId: true },
    });
    expect(personalHead?.clientStateFeedEndId).toBe(0);
  });

  it('rolls back heads and their feed allocation together', async () => {
    const before = await state();
    const head = await service.readEndId(userId);
    await expect(
      db.db.transaction(async (tx) => {
        await ThreadFeedHeadWriter.advanceInTx(tx, userId, {
          threadId,
          messageEndSeq: 10,
        });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await state()).toEqual(before);
    expect(await service.readEndId(userId)).toBe(head);
  });
  let mentionGroupSerial = 0;
  async function useLocalGroupForUserMentions() {
    // User mentions are group-scoped. Use a real local group rather than
    // interpreting group namespace tokens inside the default P2P fixture.
    await db.db
      .delete(accountThreadState)
      .where(eq(accountThreadState.accountId, userId));
    const [group] = await db.db
      .insert(groupAccount)
      .values({
        account: `!attention-mention-${++mentionGroupSerial}`,
        updatedAt: new Date(),
      })
      .returning();
    const [thread] = await db.db
      .insert(messageThread)
      .values({
        type: 'GROUP',
        curSeq: 2000,
        groupAccount: group.account,
        groupAccountId: group.id,
        authorityNamespaceId: 0,
        updatedAt: new Date(),
      })
      .returning();
    threadId = thread.id;
    await db.db.insert(relationshipPair).values({
      kind: 'GROUP_MEMBER',
      active: true,
      established: true,
      threadId,
      endpointAType: 'GROUP',
      endpointAAccount: group.account,
      endpointANamespaceId: 0,
      endpointBType: 'USER',
      endpointBAccount: 'reader',
      endpointBNamespaceId: 0,
      updatedAt: new Date(),
    });
    await db.db
      .insert(accountThreadState)
      .values({ accountId: userId, threadId, updatedAt: new Date() });
  }
  const put = (
    seq: number,
    text = 'hello',
    patch: Partial<typeof message.$inferInsert> = {},
  ) =>
    db.db
      .insert(message)
      .values(
        withMessageDigest({
          threadId,
          seq,
          contentType: 'PURE_TEXT',
          content: JSON.stringify({ text }),
          creatorAccount: 'peer',

          updatedAt: new Date(),
          ...patch,
        }),
      )
      .onConflictDoNothing();
  async function run(request: {
    threadId: number;
    localReadHwm: number;
    force?: boolean;
  }) {
    return readPositions.execute(userId, request);
  }
  async function projectCurrentHeads() {
    return db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      const heads = await tx.execute<{
        messageEndSeq: number;
        tombstoneEndSeq: number;
      }>(sql`
        SELECT COALESCE((SELECT max(seq) FROM "Message" WHERE "threadId" = ${threadId}), 0) AS "messageEndSeq",
          COALESCE((SELECT max("deletionSeq") FROM "DeletedMessage" WHERE "threadId" = ${threadId} AND "deletionSeq" IS NOT NULL), 0) AS "tombstoneEndSeq"`);
      return ThreadFeedHeadWriter.advanceInTx(tx, userId, {
        threadId,
        ...heads.rows[0],
      });
    });
  }
  async function retractMention(seq: number, deletionSeq: number) {
    await db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      await tx.insert(deletedMessage).values({
        threadId,
        publisherNamespaceId: 0,
        messageSeq: seq,
        deletionSeq,
        type: 'USER_RETRACTION',
      });
      await tx
        .update(message)
        .set({ isDeleted: true })
        .where(eq(message.seq, seq));
    });
  }
  it('counts live slots only at fanout, excluding deleted and own messages', async () => {
    expect(await state()).toMatchObject({
      unreadCount: 0,
      lastReadSeq: 0,
      threadFeedId: 1,
    });
    await put(1);
    await put(1);
    await put(2, 'self', { creatorAccount: 'reader' });
    await put(3, 'stub', { localState: 'STUB' });
    await put(4, 'already deleted', { isDeleted: true });
    expect((await state()).unreadCount).toBe(0);
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(2);
    const feedBeforeMaterialization = (await state()).threadFeedId;
    await db.db
      .update(message)
      .set({ localState: 'READY' })
      .where(eq(message.seq, 3));
    expect((await state()).unreadCount).toBe(2);
    expect((await state()).threadFeedId).toBe(feedBeforeMaterialization);
    await db.db
      .update(message)
      .set({ localState: 'FAILED' })
      .where(eq(message.seq, 3));
    expect((await state()).unreadCount).toBe(2);
    expect((await state()).threadFeedId).toBe(feedBeforeMaterialization);
    await db.db
      .update(message)
      .set({ isDeleted: true })
      .where(eq(message.seq, 1));
    await db.db
      .update(message)
      .set({ isDeleted: true })
      .where(eq(message.seq, 1));
    expect((await state()).unreadCount).toBe(2);
  });

  it.each([
    ['fanout', 'read', 'tomb'],
    ['fanout', 'tomb', 'read'],
    ['read', 'fanout', 'tomb'],
    ['read', 'tomb', 'fanout'],
    ['tomb', 'fanout', 'read'],
    ['tomb', 'read', 'fanout'],
  ])('converges for independently ordered %s / %s / %s', async (...order) => {
    await put(1);
    await put(2, 'own', { creatorAccount: 'reader' });
    await put(3, '[@All](somfp://audience/all)');
    await put(4);
    const before = await state();
    expect(before).toMatchObject({ unreadCount: 0, messageEndSeq: 0 });
    for (const action of order) {
      if (action === 'fanout') await projectCurrentHeads();
      if (action === 'read') await run({ threadId, localReadHwm: 1 });
      if (action === 'tomb') await retractMention(3, 1);
    }
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      lastReadSeq: 1,
      unreadCount: 1,
      messageEndSeq: 4,
    });
    const settled = await state();
    await projectCurrentHeads();
    expect(await state()).toEqual(settled);
    await run({ threadId, localReadHwm: 0, force: true });
    expect((await state()).unreadCount).toBe(2);
  });

  it('does not subtract unpublished messages and counts only the later unread suffix', async () => {
    for (let seq = 1; seq <= 5; seq++) await put(seq);
    await db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      await ThreadFeedHeadWriter.advanceInTx(tx, userId, {
        threadId,
        messageEndSeq: 2,
      });
    });
    expect((await state()).unreadCount).toBe(2);
    await run({ threadId, localReadHwm: 4 });
    expect((await state()).unreadCount).toBe(0);
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(1);
    await run({ threadId, localReadHwm: 1, force: true });
    expect((await state()).unreadCount).toBe(4);
  });

  it.each(['USER_RETRACTION', 'MODERATION_REMOVAL'] as const)(
    'hydrates unchanged preview slots for %s while retaining references and recounting live unread',
    async (type) => {
      for (let seq = 1; seq <= 7; seq++) await put(seq);
      expect(await projectCurrentHeads()).toEqual({
        unreadCountChanged: true,
        previewChanged: true,
        notificationPreviewChanged: true,
        synchronizationCompleted: false,
      });
      expect(await projectCurrentHeads()).toEqual({
        unreadCountChanged: false,
        previewChanged: false,
        notificationPreviewChanged: false,
      });
      const before = await state();
      await db.db.transaction(async (tx) => {
        await requireThreadContentLockInTx(tx, threadId);
        await tx.insert(deletedMessage).values({
          threadId,
          publisherNamespaceId: 0,
          messageSeq: 7,
          deletionSeq: 1,
          type,
        });
        await tx
          .update(message)
          .set({ isDeleted: true })
          .where(eq(message.seq, 7));
      });
      expect(await projectCurrentHeads()).toEqual({
        unreadCountChanged: true,
        previewChanged: false,
        notificationPreviewChanged: false,
        synchronizationCompleted: false,
      });
      expect(await state()).toMatchObject({
        unreadCount: before.unreadCount - 1,
        previewSeqs: before.previewSeqs,
      });
      const delta = await service.queryThreadFeedDelta(userId, {
        after: 0,
        previewCount: 1,
      });
      expect(delta.items[0].previews?.at(-1)).toMatchObject({
        seq: 7,
        status: type,
      });
      expect(delta.items[0].previews?.at(-1)).not.toHaveProperty('text');
      await retractMention(1, 2);
      expect(await projectCurrentHeads()).toEqual({
        unreadCountChanged: true,
        previewChanged: false,
        notificationPreviewChanged: false,
        synchronizationCompleted: false,
      });
    },
  );

  it('publishes a read tomb once without moving the thread or its slots', async () => {
    await put(1);
    await projectCurrentHeads();
    await run({ threadId, localReadHwm: 1 });
    const before = await state();
    await retractMention(1, 1);
    const feed = new ClientStateFeedService(db, {} as never, {} as never);
    const publish = () =>
      db.db.transaction(async (tx) => {
        await requireThreadContentLockInTx(tx, threadId);
        await lockAccountFeedAllocatorsInTx(tx, [userId]);
        return feed.publishThreadTombHeadInTx(tx, userId, threadId, 1);
      });
    const results = await Promise.all([publish(), publish()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const after = await state();
    expect(after.threadFeedId).toBe(before.threadFeedId + 1);
    expect(after.threadOrderId).toBe(before.threadOrderId);
    const delta = await service.queryThreadFeedDelta(userId, {
      after: before.threadFeedId,
      previewCount: 1,
    });
    const tomb = { seq: 1, status: 'USER_RETRACTION' };
    expect(delta.items[0]).toMatchObject({
      previews: [tomb],
      notificationPreviews: [tomb],
    });
  });

  it('persists independent preview slots and queries exact references after restart', async () => {
    for (let seq = 1; seq <= 7; seq++) await put(seq);
    for (let seq = 8; seq <= 12; seq++)
      await put(seq, 'own', { creatorAccount: 'reader' });
    expect((await state()).previewSeqs).toEqual([]);
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      previewSeqs: [12],
      notificationPreviewSeqs: [7],
    });
    Object.assign(service, { previews: new ThreadPreviewService(db) });
    const delta = await service.queryThreadFeedDelta(userId, {
      after: 0,
      previewCount: 1,
    });
    expect(delta.items[0].previews?.map((row) => row.seq)).toEqual([12]);
    expect(delta.items[0].notificationPreviews?.map((row) => row.seq)).toEqual([
      7,
    ]);
    await retractMention(7, 1);
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      previewSeqs: [12],
      notificationPreviewSeqs: [7],
    });
    const deleted = await service.queryThreadFeedDelta(userId, {
      after: 0,
      previewCount: 1,
    });
    expect(
      deleted.items[0].notificationPreviews?.map((row) => row.seq),
    ).toEqual([7]);
    expect(deleted.items[0].notificationPreviews?.at(-1)).toMatchObject({
      seq: 7,
      status: 'USER_RETRACTION',
    });
    expect(deleted.items[0].notificationPreviews?.at(-1)).not.toHaveProperty(
      'text',
    );
  });

  it('preserves previews across read movement and prunes only cleared history', async () => {
    for (let seq = 1; seq <= 8; seq++) await put(seq);
    await projectCurrentHeads();
    await run({ threadId, localReadHwm: 6 });
    expect((await state()).previewSeqs).toEqual([8]);
    await projectCurrentHeads();
    expect((await state()).previewSeqs).toEqual([8]);
    await run({ threadId, localReadHwm: 0, force: true });
    expect((await state()).previewSeqs).toEqual([8]);
    await new ThreadHistoryService(db).clear(threadId, 7);
    expect((await state()).previewSeqs).toEqual([8]);
  });

  it('retains an eligible preview when reads and ineligible own messages advance', async () => {
    await put(1, '[@Reader](somfp://user/reader)');
    await projectCurrentHeads();
    await run({ threadId, localReadHwm: 1 });
    expect(await state()).toMatchObject({
      lastReadSeq: 1,
      unreadCount: 0,
      previewSeqs: [1],
    });
    // A new own message advances the content head without adding an unread or notification slot.
    await put(2, 'own', { creatorAccount: 'reader' });
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      previewSeqs: [2],
      notificationPreviewSeqs: [1],
    });
    await db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      await tx
        .update(accountThreadState)
        .set({ messageVisibleThroughSeq: 2 })
        .where(eq(accountThreadState.accountId, userId));
    });
    expect(await state()).toMatchObject({
      previewSeqs: [2],
      notificationPreviewSeqs: [1],
    });
    const delta = await service.queryThreadFeedDelta(userId, {
      after: 0,
      previewCount: 1,
    });
    expect(delta.items[0].previews?.map((row) => row.seq)).toEqual([2]);
    await run({ threadId, localReadHwm: 2 });
    expect(await state()).toMatchObject({
      previewSeqs: [2],
      notificationPreviewSeqs: [1],
    });
    await put(3, 'own again', { creatorAccount: 'reader' });
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      previewSeqs: [2],
      notificationPreviewSeqs: [1],
    });
  });

  it('keeps a system notification preview after mark-read and later own messages', async () => {
    await put(1, '', {
      contentType: 'SYSTEM',
      content: JSON.stringify({
        type: 'FRIEND_ADDED',
        participants: [
          {
            account: 'reader',
            domain: localIdentityDomain(),
            profileNamespaceId: 0,
            profileRev: 0,
          },
          {
            account: 'peer',
            domain: localIdentityDomain(),
            profileNamespaceId: 0,
            profileRev: 0,
          },
        ],
      }),
      creatorAccount: '$system',
    });
    await projectCurrentHeads();
    expect((await state()).previewSeqs).toEqual([1]);
    await run({ threadId, localReadHwm: 1 });
    await put(2, 'own', { creatorAccount: 'reader' });
    await projectCurrentHeads();
    await run({ threadId, localReadHwm: 2 });
    expect((await state()).previewSeqs).toEqual([2]);
    const delta = await service.queryThreadFeedDelta(userId, {
      after: 0,
      previewCount: 1,
    });
    expect(delta.items[0].notificationPreviews).toEqual([
      expect.objectContaining({
        seq: 1,
        sender: expect.objectContaining({
          account: '$system',
          profileNamespaceId: 0,
          profileRev: 0,
        }),
        presentation: { kind: 'system' },
      }),
    ]);
  });

  it('clears a retained preview when its history is cleared', async () => {
    await put(1);
    await projectCurrentHeads();
    await run({ threadId, localReadHwm: 1 });
    expect((await state()).previewSeqs).toEqual([1]);
    await new ThreadHistoryService(db).clear(threadId, 1);
    expect((await state()).previewSeqs).toEqual([]);
  });

  it('initializes empty previews and read state atomically without a cache or task', async () => {
    await put(1);
    await projectCurrentHeads();
    const before = await state();
    const previews = new ThreadPreviewService(db);
    await expect(
      db.db.transaction(async (tx) => {
        await requireThreadContentLockInTx(tx, threadId);
        await previews.initializeReadWindowsInTx(tx, threadId, [userId]);
        throw new Error('rollback initialization');
      }),
    ).rejects.toThrow('rollback initialization');
    expect(await state()).toEqual(before);
    await db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      await previews.initializeReadWindowsInTx(tx, threadId, [userId]);
    });
    expect(await state()).toMatchObject({
      lastReadSeq: 2000,
      unreadCount: 0,
      previewSeqs: [],
    });
    expect(await db.db.select().from(durableTask)).toEqual([]);
  });

  it('counts beyond the old 1000 cap', async () => {
    await db.pool.query(
      `INSERT INTO "Message" ("threadId",seq,"contentType",content,"creatorAccount","updatedAt","payloadDigest")
      SELECT $1,s,'PURE_TEXT','{"text":"hello"}'::jsonb,'peer',now(),repeat('c', 64) FROM generate_series(1,1005) s`,
      [threadId],
    );
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(1005);
  });
  it('serializes monotonic and force reads synchronously', async () => {
    await put(1);
    await put(2);
    await put(3);
    await projectCurrentHeads();
    await run({ threadId, localReadHwm: 1 });
    await run({ threadId, localReadHwm: 2 });
    expect(await state()).toMatchObject({ lastReadSeq: 2, unreadCount: 1 });
    await run({ threadId, localReadHwm: 0, force: true });
    expect(await state()).toMatchObject({ lastReadSeq: 0, unreadCount: 3 });
    await run({ threadId, localReadHwm: 3 });
    expect(await state()).toMatchObject({ lastReadSeq: 3, unreadCount: 0 });
  });
  it('preserves monotonic reads and publishes read position changes with unchanged count', async () => {
    const initial = (await state()).threadFeedId;
    await run({ threadId, localReadHwm: 5 });
    expect((await state()).threadFeedId).toBeGreaterThan(initial);
    const head = (await state()).threadFeedId;
    await run({ threadId, localReadHwm: 3 });
    expect(await state()).toMatchObject({
      lastReadSeq: 5,
      threadFeedId: head,
    });
  });
  it('recounts effective deletion membership once across read and backward-read retries', async () => {
    await useLocalGroupForUserMentions();
    await projectCurrentHeads();
    await put(1, '[@Reader](somfp://user/0/reader)');
    await put(2, '[@Reader](somfp://user/0/reader)');
    await put(3, '[@All](somfp://audience/all)');
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(3);
    await put(2, '[@Reader](somfp://user/0/reader)');
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(3);
    await retractMention(3, 1);
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(2);
    await run({ threadId, localReadHwm: 2 });
    await retractMention(2, 2);
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(0);
    await run({ threadId, localReadHwm: 0, force: true });
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(1);
  });
  it('projects coalesced message and tomb heads without creating mention tasks', async () => {
    await put(1, '[@All](somfp://audience/all)');
    await put(2, '[@All](somfp://audience/all)');
    await retractMention(2, 1);
    expect(await db.db.select().from(durableTask)).toEqual([]);
    const before = (await state()).threadFeedId;
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      messageEndSeq: 2,
      unreadCount: 1,
      threadFeedId: before + 1,
    });
    const after = await state();
    await projectCurrentHeads();
    expect(await state()).toEqual(after);
  });
  it('handles new messages and tombs of both old and new mentions in one fanout', async () => {
    await put(1, '[@All](somfp://audience/all)');
    await projectCurrentHeads();
    expect(await state()).toMatchObject({ unreadCount: 1 });
    await put(2, '[@All](somfp://audience/all)');
    await put(3, '[@All](somfp://audience/all)');
    await retractMention(1, 1);
    await retractMention(3, 2);
    const before = await state();
    expect(before.unreadCount).toBe(1);
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      messageEndSeq: 3,
      unreadCount: 1,
      threadFeedId: before.threadFeedId + 1,
    });
    const settled = await state();
    await projectCurrentHeads();
    expect(await state()).toEqual(settled);
  });

  it('rolls back mention, content head and feed allocation together', async () => {
    await put(1, '[@All](somfp://audience/all)');
    const before = await state();
    await expect(
      db.db.transaction(async (tx) => {
        await requireThreadContentLockInTx(tx, threadId);
        await ThreadFeedHeadWriter.advanceInTx(tx, userId, {
          threadId,
          messageEndSeq: 1,
        });
        throw new Error('rollback projection');
      }),
    ).rejects.toThrow('rollback projection');
    expect(await state()).toEqual(before);
    await projectCurrentHeads();
    expect(await state()).toMatchObject({
      messageEndSeq: 1,
      threadFeedId: before.threadFeedId + 1,
    });
  });
  it('clears a mention below the history boundary without a new content head', async () => {
    await put(1, '[@All](somfp://audience/all)');
    await projectCurrentHeads();
    expect((await state()).unreadCount).toBe(1);
    await new ThreadHistoryService(db).clear(threadId, 1);
    expect(await state()).toMatchObject({
      messageEndSeq: 1,
    });
  });
  it('rolls back source count and allocator without admitting mention tasks', async () => {
    const before = await state();
    const beforeTasks = await db.db.select().from(durableTask);
    await expect(
      db.db.transaction(async (tx) => {
        await tx.insert(message).values(
          withMessageDigest({
            threadId,
            seq: 1,
            contentType: 'PURE_TEXT',
            content: '{"text":"[@All](somfp://audience/all)"}',
            creatorAccount: 'peer',

            updatedAt: new Date(),
          }),
        );
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await state()).toEqual(before);
    expect(await db.db.select().from(durableTask)).toEqual(beforeTasks);
  });
  it('reconciles history clearing and blocking', async () => {
    await put(1);
    await put(2);
    await put(3);
    await projectCurrentHeads();
    await db.db
      .update(messageThread)
      .set({ clearedSeq: 1 })
      .where(eq(messageThread.id, threadId));
    expect((await state()).unreadCount).toBe(2);
    await db.db
      .update(accountThreadState)
      .set({ blocked: true })
      .where(eq(accountThreadState.accountId, userId));
    expect((await state()).unreadCount).toBe(0);
  });

  it('reconciles visibility counts without choosing an older preview or adding tasks', async () => {
    await useLocalGroupForUserMentions();
    await put(1);
    await put(2);
    await put(3, '[@Reader](somfp://user/0/reader)');
    await projectCurrentHeads();
    const before = await state();
    expect(before).toMatchObject({
      unreadCount: 3,
      previewSeqs: [3],
    });
    const beforeOwner = await db.db.select().from(account);
    const beforeTasks = await db.db.select().from(durableTask);
    // Include a synthetic backward bound to make any implicit pruning or
    // recount observable; business departures use a newly written message head.
    for (const messageVisibleThroughSeq of [3, 2, null]) {
      await db.db.transaction(async (tx) => {
        await requireThreadContentLockInTx(tx, threadId);
        await tx
          .update(accountThreadState)
          .set({ messageVisibleThroughSeq })
          .where(eq(accountThreadState.accountId, userId));
      });
      expect(await state()).toMatchObject({
        messageVisibleThroughSeq,
        unreadCount: messageVisibleThroughSeq === 2 ? 2 : 3,
        previewSeqs: [3],
      });
      expect(await db.db.select().from(durableTask)).toEqual(beforeTasks);
    }
  });
  it('rejects an ahead cursor and advances across an empty compacted range', async () => {
    await expect(
      service.queryThreadFeedDelta(userId, { after: 2 }),
    ).rejects.toThrow('invalid attention feed range');
    await put(1);
    await projectCurrentHeads();
    const page = await service.queryThreadFeedDelta(userId, {
      after: 0,
      through: 1,
    });
    expect(page).toMatchObject({
      scannedThrough: 1,
      hasMore: false,
      items: [],
    });
    const tail = await service.queryThreadFeedDelta(userId, { after: 1 });
    expect(tail.items[0]).toMatchObject({ threadId, unreadCount: 1 });
  });
  it('fails allocator overflow atomically', async () => {
    await db.db
      .update(account)
      .set({ threadFeedEndId: 2147483647 })
      .where(eq(account.id, userId));
    await put(1);
    await expect(projectCurrentHeads()).rejects.toThrow();
    expect((await state()).unreadCount).toBe(0);
  });
  it('serializes concurrent insertion, read advancement and deletion without count drift', async () => {
    await put(1);
    await Promise.all([
      db.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM "MessageThread" WHERE id = ${threadId} FOR UPDATE`,
        );
        await tx.insert(message).values(
          withMessageDigest({
            threadId,
            seq: 2,
            contentType: 'PURE_TEXT',
            content: '{"text":"late"}',
            creatorAccount: 'peer',

            updatedAt: new Date(),
          }),
        );
      }),
      run({ threadId, localReadHwm: 2 }),
      db.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM "MessageThread" WHERE id = ${threadId} FOR UPDATE`,
        );
        await tx
          .update(message)
          .set({ isDeleted: true })
          .where(eq(message.seq, 1));
      }),
    ]);
    await projectCurrentHeads();
    expect(await state()).toMatchObject({ lastReadSeq: 2, unreadCount: 0 });
  });
  it('pages multiple compacted rows without advancing past the fixed target', async () => {
    for (let i = 0; i < 2; i++) {
      const [thread] = await db.db
        .insert(messageThread)
        .values({ type: 'P2P', updatedAt: new Date() })
        .returning();
      await db.db.insert(relationshipPair).values({
        kind: 'P2P',
        threadId: thread.id,
        active: true,
        endpointAType: 'USER',
        endpointAAccount: `peer-${i}`,
        endpointANamespaceId: 0,
        endpointBType: 'USER',
        endpointBAccount: 'reader',
        endpointBNamespaceId: 0,
      });
      await db.db.insert(accountThreadState).values({
        accountId: userId,
        threadId: thread.id,
        updatedAt: new Date(),
      });
    }
    const first = await service.queryThreadFeedDelta(userId, {
      after: 0,
      take: 1,
    });
    expect(first).toMatchObject({
      through: 3,
      scannedThrough: 1,
      hasMore: true,
    });
    await put(1);
    await projectCurrentHeads();
    const second = await service.queryThreadFeedDelta(userId, {
      after: first.scannedThrough,
      through: first.through,
    });
    expect(second).toMatchObject({
      through: 3,
      scannedThrough: 3,
      hasMore: false,
    });
    expect(second.items).toHaveLength(2);
    expect(
      (await service.queryThreadFeedDelta(userId, { after: 3 })).items[0]
        .unreadCount,
    ).toBe(1);
  });
});
