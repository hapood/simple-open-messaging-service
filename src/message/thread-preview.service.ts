import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import {
  requireThreadContentLockInTx,
  type ThreadContentLock,
} from '../common/locks/thread-content-lock.js';
import {
  localAccountsForTargetsInTx,
  type AccountTarget,
} from '../user/account-address.js';
import { applyReadPositionInTx } from './thread-read-position.service.js';
import { enqueueMessageFanoutsInTx } from './thread-fanout-task.js';
import { THREAD_PREVIEW_LIMIT } from './thread-preview-limit.js';
import type { MessageDeleteType } from '../database/enums.js';

/** Database-backed preview references and source message publication. */
@Injectable()
export class ThreadPreviewService {
  readonly limit = THREAD_PREVIEW_LIMIT;
  constructor(private readonly database: DatabaseService) {}

  /** Activation starts empty at the current read boundary, in the owning transaction. */
  async initializeReadWindowsInTx(
    tx: DatabaseTransaction,
    threadId: number,
    targets: readonly AccountTarget[],
    threadLock?: ThreadContentLock,
  ): Promise<void> {
    const lock = await requireThreadContentLockInTx(tx, threadId, threadLock);
    if (targets.length === 0) return;
    const accounts = await localAccountsForTargetsInTx(tx, targets);
    if (accounts.length === 0) return;
    const owners = await tx.execute<{
      accountId: number;
      lastReadSeq: number;
    }>(sql`
      SELECT a.id AS "accountId",
        LEAST(t."curSeq", COALESCE(s."messageVisibleThroughSeq", t."curSeq"))::integer AS "lastReadSeq"
      FROM "AccountThreadState" s JOIN "Account" a ON a.id = s."accountId"
      JOIN "MessageThread" t ON t.id = s."threadId"
      WHERE t.id = ${threadId} AND a.id IN (${sql.join(
        accounts.map((a) => sql`${a.id}`),
        sql`, `,
      )})
        AND a."namespaceId" = 0 AND a.availability = 'AVAILABLE'
      ORDER BY a.id`);
    for (const owner of owners.rows) {
      await applyReadPositionInTx(tx, lock, owner.accountId, {
        threadId,
        localReadHwm: owner.lastReadSeq,
      });
      await tx.execute(sql`UPDATE "AccountThreadState" SET "updatedAt" = CURRENT_TIMESTAMP,
        "previewSeqs" = '{}', "notificationPreviewSeqs" = '{}'
        WHERE "accountId" = ${owner.accountId} AND "threadId" = ${threadId}
          AND (cardinality("previewSeqs") > 0 OR cardinality("notificationPreviewSeqs") > 0)`);
    }
  }

  /** Read exactly the stored slots in the caller's snapshot; never refill history here. */
  async readInTx(
    tx: DatabaseTransaction,
    accountId: number,
    threadId: number,
    take: number,
  ) {
    const result = await tx.execute<{
      inList: boolean;
      inNotifications: boolean;
      seq: number;
      createdAt: string;
      creatorAccount: string;
      profileNamespaceId: number;
      profileRev: number;
      isDeleted: boolean;
      deletionType: MessageDeleteType | null;
      contentType: string | null;
      content: string | null;
    }>(sql`
      SELECT m.seq = ANY(s."previewSeqs"[1:${take}]) AS "inList",
        m.seq = ANY(s."notificationPreviewSeqs"[1:${take}]) AS "inNotifications",
        m.seq, m."createdAt"::text AS "createdAt", m."creatorAccount",
        m."profileNamespaceId", m."profileRev", m."isDeleted",
        COALESCE(d.type, federated.type) AS "deletionType",
        CASE WHEN m."isDeleted" THEN NULL ELSE m."contentType" END AS "contentType",
        CASE WHEN m."isDeleted" THEN NULL ELSE m.content::text END AS content
      FROM "AccountThreadState" s
      JOIN "Message" m ON m."threadId" = s."threadId" AND m.seq = ANY(s."previewSeqs"[1:${take}] || s."notificationPreviewSeqs"[1:${take}])
      LEFT JOIN "DeletedMessage" d
        ON d."threadId" = m."threadId"
        AND d."messageSeq" = m.seq
      LEFT JOIN "FederatedMessageTombstone" federated
        ON federated."threadId" = m."threadId"
        AND federated."publisherNamespaceId" = m."publisherNamespaceId"
        AND federated."messageSeq" = m."originSeq"
        AND federated.consumed = true
      WHERE s."accountId" = ${accountId} AND s."threadId" = ${threadId} AND NOT s.blocked
        AND m.seq > COALESCE((SELECT "clearedSeq" FROM "MessageThread" WHERE id = s."threadId"), 0)
        AND m.seq <= LEAST(s."messageEndSeq", COALESCE(s."messageVisibleThroughSeq", s."messageEndSeq"))
      ORDER BY m.seq ASC`);
    for (const row of result.rows) {
      if (row.isDeleted && row.deletionType === null)
        throw new Error('Deleted preview message has no deletion fact');
    }
    return result.rows;
  }

  /** Commit one message and both independently coalescible fanout tasks atomically. */
  async commitMessage<T extends { seq: number; threadId: number } | null>(
    threadId: number,
    write: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return this.database.db.transaction(async (tx) => {
      const lock = await requireThreadContentLockInTx(tx, threadId);
      const result = await write(tx);
      if (result === null) return result;
      if (result.threadId !== threadId)
        throw new Error('Message thread mismatch');
      const heads = await tx.execute<{
        curSeq: number;
        tombstoneEndSeq: number;
      }>(sql`
        SELECT "curSeq", "tombstoneEndSeq" FROM "MessageThread" WHERE id = ${threadId}`);
      const head = heads.rows[0];
      if (!head) throw new Error('Message thread disappeared');
      await enqueueMessageFanoutsInTx(tx, lock, {
        threadId,
        messageEndSeq: head.curSeq,
        tombstoneEndSeq: head.tombstoneEndSeq,
      });
      return result;
    });
  }
}
