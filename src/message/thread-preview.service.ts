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

// TODO: Separate thread-list preview head from peer-only notification/unread head.
// Preview must include successful self messages as well as peer messages and expose
// their exact author. Audit existing references first: a dedicated preview seq may
// suffice if content/author can be resolved from that same message consistently.
// Update on authoritative message commit, including self sends; deletion/retraction
// invalidates the referenced preview and publishes the changed thread projection.
// Guard invalidation by seq so an old revoke cannot clear a newer preview. Define
// whether invalidation clears or selects a predecessor; do not silently infer it.
// Keep notification/read coordinates unchanged. Propagate browser/native feed data
// atomically; add any needed schema field through a new migration, not old SQL edits.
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
      await tx.execute(sql`UPDATE "AccountThreadState" SET "updatedAt" = CURRENT_TIMESTAMP, "previewSeqs" = '{}'
        WHERE "accountId" = ${owner.accountId} AND "threadId" = ${threadId} AND "previewSeqs" <> '{}'::integer[]`);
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
      SELECT m.seq, m."createdAt"::text AS "createdAt", m."creatorAccount",
        m."profileNamespaceId", m."profileRev", m."isDeleted",
        COALESCE(d.type, federated.type) AS "deletionType",
        CASE WHEN m."isDeleted" THEN NULL ELSE m."contentType" END AS "contentType",
        CASE WHEN m."isDeleted" THEN NULL ELSE m.content::text END AS content
      FROM "AccountThreadState" s
      JOIN "Message" m ON m."threadId" = s."threadId" AND m.seq = ANY(s."previewSeqs"[1:1])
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
