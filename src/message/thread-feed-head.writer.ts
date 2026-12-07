import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
type ThreadProjectionState = {
  unreadCount: number;
  unreadRevision: number;
  currentUnreadRevision: number;
  previewSeqs: number[];
  previewDeletedSeqs: number[];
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
         s."unreadCount", s."previewSeqs", s."previewDeletedSeqs", s."lastReadSeq", s."messageEndSeq",
        s."threadProfileRev", s."profileSourceId", s.blocked, t."clearedSeq", s."messageVisibleThroughSeq"
      FROM "AccountThreadState" s
      JOIN "MessageThread" t ON t.id = s."threadId"
      LEFT JOIN "IdentityNamespace" origin ON origin.id = t."authorityNamespaceId"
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

  /**
   * Extend the stored preview memory only with newly published eligible messages.
   * Read cursors do not own this projection: an ineligible message or mark-read
   * must not evict the last useful conversation preview.
   */
  static async previewSeqsInTx(
    tx: DatabaseTransaction,
    accountId: number,
    threadId: number,
    previous: ThreadProjectionState,
    next: { messageEndSeq: number },
  ): Promise<number[]> {
    const lower = previous.clearedSeq ?? 0;
    const retained = previous.previewSeqs
      .filter(
        (seq) =>
          seq > lower &&
          (previous.messageVisibleThroughSeq === null ||
            seq <= previous.messageVisibleThroughSeq),
      )
      .slice(0, 1);
    if (previous.blocked) return retained;
    const upper = Math.min(
      next.messageEndSeq,
      previous.messageVisibleThroughSeq ?? next.messageEndSeq,
    );
    // Keep the selected maximum even when unavailable: it is also the fence
    // preventing a later retry from refilling an older preview.
    if (lower >= upper) return retained;
    const result = await tx.execute<{ seq: number }>(sql`
      SELECT m.seq FROM "Message" m
      JOIN "AccountThreadState" s ON s."threadId" = m."threadId" AND s."accountId" = ${accountId}
      JOIN "MessageThread" t ON t.id = m."threadId"
      WHERE m."threadId" = ${threadId}
        AND m.seq > ${Math.max(previous.previewSeqs[0] ?? 0, lower)} AND m.seq <= ${upper}
        AND NOT m."isDeleted" AND attention_message_eligible(m, s, t."clearedSeq")
      ORDER BY m.seq DESC LIMIT ${1}`);
    return [...new Set([...result.rows.map((row) => row.seq), ...retained])]
      .sort((left, right) => right - left)
      .slice(0, 1);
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
    const unchanged = { unreadCountChanged: false, previewChanged: false };
    const state = await this.readStateInTx(tx, accountId, target.threadId);
    if (!state || state.blocked) return unchanged;
    const messageEndSeq = Math.max(state.messageEndSeq, target.messageEndSeq);
    const previewSeqs = await this.previewSeqsInTx(
      tx,
      accountId,
      target.threadId,
      state,
      {
        messageEndSeq,
      },
    );
    const previewDeletedRows =
      previewSeqs.length === 0
        ? []
        : (
            await tx.execute<{ seq: number }>(sql`
              SELECT seq FROM "Message"
              WHERE "threadId" = ${target.threadId}
                AND seq = ANY(${sql.param(previewSeqs)}::integer[])
                AND "isDeleted" = true
              ORDER BY seq ASC`)
          ).rows;
    const previewDeletedSeqs = previewDeletedRows.map((row) => row.seq);
    const previewSeqsChanged =
      previewSeqs.length !== state.previewSeqs.length ||
      previewSeqs.some((seq, index) => seq !== state.previewSeqs[index]);
    const previewDeletedChanged =
      previewDeletedSeqs.length !== state.previewDeletedSeqs.length ||
      previewDeletedSeqs.some(
        (seq, index) => seq !== state.previewDeletedSeqs[index],
      );
    const previewChanged = previewSeqsChanged || previewDeletedChanged;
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
        "previewDeletedSeqs" = ${sql.param(previewDeletedSeqs)}::integer[],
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
          OR "AccountThreadState"."previewDeletedSeqs" IS DISTINCT FROM ${sql.param(previewDeletedSeqs)}::integer[])`);
    return {
      unreadCountChanged: unreadCount !== state.unreadCount,
      synchronizationCompleted: state.unreadCount === -1 && unreadCount >= 0,
      previewChanged,
    };
  }
}
