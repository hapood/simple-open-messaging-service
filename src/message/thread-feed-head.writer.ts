import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { THREAD_PREVIEW_LIMIT } from './thread-preview-limit.js';

function different(a: number[], b: number[]) {
  return a.length !== b.length || a.some((seq, index) => seq !== b[index]);
}

type ThreadProjectionState = {
  notificationPreviewSeqs: number[];
  unreadCount: number;
  unreadRevision: number;
  currentUnreadRevision: number;
  previewSeqs: number[];
  lastReadSeq: number;
  messageEndSeq: number;
  threadProfileRev: number;
  profileSourceId: number | null;
  blocked: boolean;
  clearedSeq: number | null;
  messageVisibleThroughSeq: number | null;
};

export interface ThreadProjectionChange {
  unreadCountChanged: boolean;
  synchronizationCompleted?: boolean;
  previewChanged: boolean;
  notificationPreviewChanged: boolean;
}

/** Publish content coordinates and counts; the row trigger allocates the shared feed ID. */
export class ThreadFeedHeadWriter {
  static async readStateInTx(
    tx: DatabaseTransaction,
    accountId: number,
    threadId: number,
  ) {
    const result = await tx.execute<ThreadProjectionState>(sql`
      SELECT s."unreadRevision" AS "unreadRevision", t."unreadRevision" AS "currentUnreadRevision",
         s."unreadCount", s."previewSeqs", s."notificationPreviewSeqs",
         s."lastReadSeq", s."messageEndSeq",
        s."threadProfileRev", s."profileSourceId", s.blocked, t."clearedSeq", s."messageVisibleThroughSeq"
      FROM "AccountThreadState" s
      JOIN "MessageThread" t ON t.id = s."threadId"
      WHERE s."accountId" = ${accountId} AND s."threadId" = ${threadId}
      FOR NO KEY UPDATE OF s`);
    return result.rows[0];
  }

  /** Recount under the thread lock: retries and old deletion tasks cannot subtract twice. */
  static async recountInTx(
    tx: DatabaseTransaction,
    accountId: number,
    threadId: number,
    lastReadSeq: number,
    messageEndSeq: number,
  ): Promise<number> {
    const result = await tx.execute<{ count: number }>(sql`
      SELECT thread_unread_count(s, t."clearedSeq", ${lastReadSeq}, ${messageEndSeq}) AS count
      FROM "AccountThreadState" s JOIN "MessageThread" t ON t.id = s."threadId"
      WHERE s."accountId" = ${accountId} AND s."threadId" = ${threadId}`);
    if (!result.rows[0]) throw new Error('Unread projection state disappeared');
    return result.rows[0].count;
  }

  /** Decode completeness before exposing a numeric interval delta. */
  static async intervalCountInTx(
    tx: DatabaseTransaction,
    accountId: number,
    threadId: number,
    afterSeq: number,
    throughSeq: number,
  ): Promise<{ complete: false } | { complete: true; count: number }> {
    const value = await this.recountInTx(
      tx,
      accountId,
      threadId,
      afterSeq,
      throughSeq,
    );
    return value === -1
      ? { complete: false }
      : { complete: true, count: value };
  }

  /** Interval arithmetic is valid only while the durable membership fence matches.
   * Unknown counts and changed coverage always use the complete interval. */
  static async countInTx(
    tx: DatabaseTransaction,
    accountId: number,
    threadId: number,
    state: ThreadProjectionState,
    nextRead: number,
    nextEnd: number,
  ): Promise<number> {
    if (
      state.unreadCount < 0 ||
      state.unreadRevision !== state.currentUnreadRevision
    )
      return this.recountInTx(tx, accountId, threadId, nextRead, nextEnd);
    const oldLower = Math.max(state.lastReadSeq, state.clearedSeq ?? 0);
    const newLower = Math.max(nextRead, state.clearedSeq ?? 0);
    const oldUpper = Math.min(
      state.messageEndSeq,
      state.messageVisibleThroughSeq ?? state.messageEndSeq,
    );
    const newUpper = Math.min(
      nextEnd,
      state.messageVisibleThroughSeq ?? nextEnd,
    );
    // Publication and viewport writers each change one boundary under the thread lock.
    if (nextRead !== state.lastReadSeq && nextEnd !== state.messageEndSeq)
      return this.recountInTx(tx, accountId, threadId, nextRead, nextEnd);
    const range =
      nextRead === state.lastReadSeq
        ? {
            lo: Math.max(newLower, Math.min(oldUpper, newUpper)),
            hi: Math.max(oldUpper, newUpper),
            sign: newUpper >= oldUpper ? 1 : -1,
          }
        : {
            lo: Math.min(oldLower, newLower),
            hi: Math.min(Math.max(oldLower, newLower), newUpper),
            sign: newLower >= oldLower ? -1 : 1,
          };
    if (range.lo >= range.hi) return state.unreadCount;
    const delta = await this.intervalCountInTx(
      tx,
      accountId,
      threadId,
      range.lo,
      range.hi,
    );
    if (!delta.complete) return -1;
    return state.unreadCount + range.sign * delta.count;
  }

  /** Each descending window is its own high-water fence. Keep unavailable slots
   * behind a temporary ceiling and never replace tombstones with predecessors. */
  static async previewSeqsInTx(
    tx: DatabaseTransaction,
    accountId: number,
    threadId: number,
    previous: ThreadProjectionState,
    next: { messageEndSeq: number },
  ) {
    const lower = previous.clearedSeq ?? 0;
    const upper = Math.min(
      next.messageEndSeq,
      previous.messageVisibleThroughSeq ?? next.messageEndSeq,
    );
    const listAfter = Math.max(previous.previewSeqs[0] ?? 0, lower);
    const peerAfter = Math.max(previous.notificationPreviewSeqs[0] ?? 0, lower);
    const candidates =
      previous.blocked || Math.min(listAfter, peerAfter) >= upper
        ? []
        : (
            await tx.execute<{ seq: number; notification: boolean }>(sql`
        (SELECT m.seq, false AS notification FROM "Message" m
          WHERE m."threadId" = ${threadId} AND m.seq > ${listAfter} AND m.seq <= ${upper}
          ORDER BY m.seq DESC LIMIT ${THREAD_PREVIEW_LIMIT})
        UNION ALL
        (SELECT m.seq, true AS notification FROM "Message" m
          JOIN "AccountThreadState" s ON s."threadId" = m."threadId" AND s."accountId" = ${accountId}
          WHERE m."threadId" = ${threadId} AND m.seq > ${peerAfter} AND m.seq <= ${upper}
            AND attention_message_eligible(m, s, ${lower})
          ORDER BY m.seq DESC LIMIT ${THREAD_PREVIEW_LIMIT})`)
          ).rows;
    const extend = (stored: number[], notification: boolean) =>
      [
        ...candidates
          .filter((row) => row.notification === notification)
          .map((row) => row.seq),
        ...stored.filter((seq) => seq > lower),
      ]
        .sort((a, b) => b - a)
        .slice(0, THREAD_PREVIEW_LIMIT);
    return {
      previewSeqs: extend(previous.previewSeqs, false),
      notificationPreviewSeqs: extend(previous.notificationPreviewSeqs, true),
    };
  }

  /** Publish the end-anchored group profile revision to members whose stored
   * copy is behind. Blocked recipients stay stale; unblocking re-reads the head.
   * Caller holds the thread lock and runs this after the content-head writes;
   * the allocation trigger numbers each changed row for the thread feed. */
  static async advanceGroupProfileInTx(
    tx: DatabaseTransaction,
    input: {
      threadId: number;
      userIds: readonly number[];
      profileRev: number;
      profileSourceId: number | null;
    },
  ): Promise<number[]> {
    if (input.userIds.length === 0 || input.profileSourceId === null) return [];
    const changed = await tx.execute<{ accountId: number }>(sql`
      UPDATE "AccountThreadState" s
      SET "updatedAt" = CURRENT_TIMESTAMP,
        "threadProfileRev" = ${input.profileRev},
        "profileSourceId" = ${input.profileSourceId}
      FROM unnest(${sql.param([...input.userIds])}::integer[]) AS u(id)
      WHERE s."threadId" = ${input.threadId} AND s."accountId" = u.id
        AND s.blocked = false
        AND (s."profileSourceId" IS NULL OR s."profileSourceId" < ${input.profileSourceId})
        AND s."threadProfileRev" IS DISTINCT FROM ${input.profileRev}
      RETURNING s."accountId" AS "accountId"`);
    return changed.rows.map(({ accountId }) => accountId);
  }

  /** Publish the group profile revision from the canonical GROUP_PROFILE fact. No-op for P2P. */
  static async reconcileGroupProfileInTx(
    tx: DatabaseTransaction,
    input: { threadId: number; userIds: readonly number[] },
  ): Promise<number[]> {
    const result = await tx.execute<{
      profileRev: number;
      profileSourceId: number | null;
    }>(sql`
      SELECT meta."profileRev",
        fact."feedId" AS "profileSourceId"
      FROM "GroupMeta" meta
      LEFT JOIN "GroupMetaMemberFeed" fact ON fact."threadId" = meta."threadId"
        AND fact.operation = 'GROUP_PROFILE'
        AND fact.body -> 'profileRev' = to_jsonb(meta."profileRev")
      WHERE meta."threadId" = ${input.threadId} LIMIT 1`);
    const head = result.rows[0];
    if (!head) return [];
    if (head.profileRev > 0 && head.profileSourceId === null)
      throw new Error(
        'group profile reference has no matching GROUP_PROFILE item',
      );
    return this.advanceGroupProfileInTx(tx, {
      threadId: input.threadId,
      userIds: input.userIds,
      profileRev: head.profileRev,
      profileSourceId: head.profileSourceId,
    });
  }

  /** Caller holds the thread lock, checks authorization, and checkpoints in this transaction. */
  static async advanceInTx(
    tx: DatabaseTransaction,
    accountId: number,
    target: {
      threadId: number;
      messageEndSeq: number;
      profileRev?: number;
    },
  ): Promise<ThreadProjectionChange> {
    const unchanged = {
      unreadCountChanged: false,
      previewChanged: false,
      notificationPreviewChanged: false,
    };
    const state = await this.readStateInTx(tx, accountId, target.threadId);
    if (!state || state.blocked) return unchanged;
    const messageEndSeq = Math.max(state.messageEndSeq, target.messageEndSeq);
    const { previewSeqs, notificationPreviewSeqs } = await this.previewSeqsInTx(
      tx,
      accountId,
      target.threadId,
      state,
      {
        messageEndSeq,
      },
    );
    // Tomb publication advances the feed independently of these reference changes.
    const previewChanged = different(previewSeqs, state.previewSeqs);
    const notificationPreviewChanged = different(
      notificationPreviewSeqs,
      state.notificationPreviewSeqs,
    );
    const unreadCount = await this.countInTx(
      tx,
      accountId,
      target.threadId,
      state,
      state.lastReadSeq,
      messageEndSeq,
    );
    if (
      !previewChanged &&
      !notificationPreviewChanged &&
      messageEndSeq === state.messageEndSeq &&
      unreadCount === state.unreadCount &&
      state.unreadRevision === state.currentUnreadRevision
    )
      return unchanged;
    await tx.execute(sql`
      WITH selected_peer_profile AS (
        SELECT message.seq, message."profileRev"
        FROM "Message" message
        JOIN "Account" viewer ON viewer.id = ${accountId}
        WHERE message."threadId" = ${target.threadId}
          AND message.seq > ${Math.max(state.messageEndSeq, state.profileSourceId ?? 0)}
          AND message.seq <= ${target.messageEndSeq}
          AND message."creatorAccount" IS NOT NULL
          AND message."creatorAccount" <> '$system'
          AND NOT (message."creatorAccount" = viewer.account
            AND message."profileNamespaceId" = 0)
        ORDER BY message.seq DESC LIMIT 1
      )
      UPDATE "AccountThreadState" SET
        "updatedAt" = CURRENT_TIMESTAMP,
        "previewSeqs" = ${sql.param(previewSeqs)}::integer[],
        "notificationPreviewSeqs" = ${sql.param(notificationPreviewSeqs)}::integer[],
        "unreadCount" = ${unreadCount},
        "unreadRevision" = ${state.currentUnreadRevision},
        "messageEndSeq" = GREATEST("AccountThreadState"."messageEndSeq", ${target.messageEndSeq}),
        "threadProfileRev" = CASE WHEN thread.type = 'P2P' THEN COALESCE((
            SELECT "profileRev" FROM selected_peer_profile
          ), "AccountThreadState"."threadProfileRev")
          ELSE "AccountThreadState"."threadProfileRev" END,
        "profileSourceId" = CASE WHEN thread.type = 'P2P'
          AND EXISTS (SELECT 1 FROM selected_peer_profile
            WHERE "profileRev" IS DISTINCT FROM ${state.threadProfileRev})
          THEN (SELECT seq FROM selected_peer_profile)
          ELSE "AccountThreadState"."profileSourceId" END
      FROM "MessageThread" thread
      WHERE "AccountThreadState"."accountId" = ${accountId}
        AND "AccountThreadState"."threadId" = ${target.threadId}
        AND thread.id = ${target.threadId}
        AND "AccountThreadState".blocked = false
        AND ("AccountThreadState"."messageEndSeq" < ${target.messageEndSeq}
          OR "AccountThreadState"."unreadRevision" IS DISTINCT FROM ${state.currentUnreadRevision}::integer
           OR "AccountThreadState"."unreadCount" IS DISTINCT FROM ${unreadCount}::integer
          OR "AccountThreadState"."previewSeqs" IS DISTINCT FROM ${sql.param(previewSeqs)}::integer[]
          OR "AccountThreadState"."notificationPreviewSeqs" IS DISTINCT FROM ${sql.param(notificationPreviewSeqs)}::integer[])`);
    return {
      unreadCountChanged: unreadCount !== state.unreadCount,
      synchronizationCompleted: state.unreadCount === -1 && unreadCount >= 0,
      previewChanged,
      notificationPreviewChanged,
    };
  }
}
