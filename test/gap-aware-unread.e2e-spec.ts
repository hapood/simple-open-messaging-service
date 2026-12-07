import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../src/database/database.service.js';
import {
  account,
  accountThreadState,
  messageThread,
  message,
} from '../src/database/schema.js';
import { withMessageDigest } from './support/message-fixture.js';
import { truncateTablesForTest } from './support/truncate.js';
import { ThreadFeedHeadWriter } from '../src/message/thread-feed-head.writer.js';
import { requireThreadContentLockInTx } from '../src/common/locks/thread-content-lock.js';

describe('gap-aware live unread SQL', () => {
  const db = new DatabaseService();
  let accountId: number;
  let threadId: number;
  beforeAll(() => db.onModuleInit());
  afterAll(() => db.onApplicationShutdown());
  beforeEach(async () => {
    await truncateTablesForTest(
      db.pool,
      'TRUNCATE "Account", "MessageThread", "DurableTask" RESTART IDENTITY CASCADE',
    );
    [accountId] = (
      await db.db.insert(account).values({ account: 'reader' }).returning()
    ).map((x) => x.id);
    [threadId] = (
      await db.db
        .insert(messageThread)
        .values({ type: 'P2P', curSeq: 100, updatedAt: new Date() })
        .returning()
    ).map((x) => x.id);
    await db.db
      .insert(accountThreadState)
      .values({ accountId, threadId, updatedAt: new Date() });
    for (const seq of [2, 8, 10])
      await db.db.insert(message).values(
        withMessageDigest({
          threadId,
          seq,
          contentType: 'PURE_TEXT',
          content: JSON.stringify({ text: 'hello' }),
          creatorAccount: 'peer',
          updatedAt: new Date(),
        }),
      );
  });
  const count = (read = 0, end = 10) =>
    db.db.transaction(async (tx) => {
      await requireThreadContentLockInTx(tx, threadId);
      return ThreadFeedHeadWriter.recountInTx(
        tx,
        accountId,
        threadId,
        read,
        end,
      );
    });
  it('translates each gap, ignores terminal and outside gaps, and converges at the read boundary', async () => {
    expect(await count()).toBe(3);
    await db.db.execute(
      sql`INSERT INTO "FederationThreadHistoryGap" ("threadId", "namespaceId", "startSeq", "endSeq", "messageSeqOffset", recoverable, "updatedAt") VALUES (${threadId}, 0, 1, 3, 2, true, CURRENT_TIMESTAMP)`,
    );
    expect(await count()).toBe(-1);
    expect(await count(5)).toBe(2);
    expect(await count(0, 0)).toBe(0);
    await db.db.execute(
      sql`UPDATE "FederationThreadHistoryGap" SET recoverable = false WHERE "threadId" = ${threadId}`,
    );
    expect(await count()).toBe(3);
    await db.db.execute(
      sql`DELETE FROM "FederationThreadHistoryGap" WHERE "threadId" = ${threadId}`,
    );
    expect(await count()).toBe(3);
  });
  it('fences deletion and reverse insertion while allowing append-only interval counting', async () => {
    const project = () =>
      db.db.transaction(async (tx) => {
        await requireThreadContentLockInTx(tx, threadId);
        return ThreadFeedHeadWriter.advanceInTx(tx, accountId, {
          threadId,
          messageEndSeq: 10,
        });
      });
    await project();
    const before = await db.db.execute<{ revision: number }>(
      sql`SELECT "unreadRevision" AS revision FROM "MessageThread" WHERE id = ${threadId}`,
    );
    await db.db.insert(message).values(
      withMessageDigest({
        threadId,
        seq: 6,
        contentType: 'PURE_TEXT',
        content: '{"text":"reverse"}',
        creatorAccount: 'peer',
        updatedAt: new Date(),
      }),
    );
    const after = await db.db.execute<{ revision: number }>(
      sql`SELECT "unreadRevision" AS revision FROM "MessageThread" WHERE id = ${threadId}`,
    );
    expect(after.rows[0].revision).toBeGreaterThan(before.rows[0].revision);
    await project();
    expect(await count()).toBe(4);
    await db.db.execute(
      sql`UPDATE "Message" SET "isDeleted" = true WHERE "threadId" = ${threadId} AND seq = 6`,
    );
    await project();
    expect(await count()).toBe(3);
    expect(await project()).toEqual({
      unreadCountChanged: false,
      previewChanged: false,
    });
  });

  it('publishes empty-page completeness changes at the same head exactly once', async () => {
    const project = () =>
      db.db.transaction(async (tx) => {
        await requireThreadContentLockInTx(tx, threadId);
        return ThreadFeedHeadWriter.advanceInTx(tx, accountId, {
          threadId,
          messageEndSeq: 10,
        });
      });
    await db.db.execute(
      sql`INSERT INTO "FederationThreadHistoryGap" ("threadId", "namespaceId", "startSeq", "endSeq", "messageSeqOffset", recoverable, "updatedAt") VALUES (${threadId}, 0, 3, 7, 0, true, CURRENT_TIMESTAMP)`,
    );
    await project();
    await db.db.execute(
      sql`DELETE FROM "FederationThreadHistoryGap" WHERE "threadId" = ${threadId}`,
    );
    expect(await project()).toMatchObject({
      unreadCountChanged: true,
      synchronizationCompleted: true,
      previewChanged: false,
    });
    expect(await project()).toEqual({
      unreadCountChanged: false,
      previewChanged: false,
    });
  });
});
