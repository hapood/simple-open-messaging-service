import { Inject, Injectable, Logger } from '@nestjs/common';
import { PushService } from '../push/push.service.js';
import { sql } from 'drizzle-orm';
import { BusinessCode } from '../common/business-code.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import type { MarkReadDto } from '../dto/message.dto.js';
import { SseService } from '../gateway/sse.service.js';
import {
  acquireThreadContentLockInTx,
  requireThreadContentLockInTx,
  type ThreadContentLock,
} from '../common/locks/thread-content-lock.js';
import {
  type BusinessRejection,
  rejectBusinessCommand,
} from '../common/business-command-result.js';
import { ThreadFeedHeadWriter } from './thread-feed-head.writer.js';
import { MeasureBusinessOperation } from '../diagnostics/execution-measurement.js';

const logger = new Logger('ThreadReadPositionService');

export type ThreadReadPositionResult =
  | { status: 'APPLIED'; lastReadSeq: number }
  | BusinessRejection;

/** Synchronously commits one local account's viewport read position. */
@Injectable()
export class ThreadReadPositionService {
  @Inject(PushService) private readonly push!: PushService;

  constructor(
    private readonly database: DatabaseService,
    private readonly sse: SseService,
  ) {}

  @MeasureBusinessOperation('message.mark-read')
  async execute(
    accountId: number,
    request: MarkReadDto,
  ): Promise<ThreadReadPositionResult> {
    if (!Number.isInteger(request.localReadHwm) || request.localReadHwm < 0)
      return rejectBusinessCommand(
        'INVALID_READ_POSITION',
        BusinessCode.VALIDATION_FAILED,
        'read position must be a nonnegative integer',
      );
    const committed = await this.database.db.transaction(async (tx) => {
      const threadLock = await acquireThreadContentLockInTx(
        tx,
        request.threadId,
      );
      if (!threadLock)
        return { applied: false as const, outcome: threadNotFound() };
      const lastReadSeq = await tryApplyReadPositionInTx(
        tx,
        threadLock,
        accountId,
        request,
      );
      if (lastReadSeq === undefined)
        return { applied: false as const, outcome: threadNotFound() };
      const head = await tx.execute<{ threadFeedEndId: number }>(sql`
        SELECT "threadFeedEndId" FROM "Account" WHERE id = ${accountId}`);
      if (!head.rows[0])
        throw new Error('Read-position account disappeared while locked');
      return {
        applied: true as const,
        outcome: { status: 'APPLIED' as const, lastReadSeq },
        threadFeedEndId: head.rows[0].threadFeedEndId,
      };
    });
    if (committed.applied) {
      this.sse.onThreadFeedUpdated(accountId, {
        threadFeedEndId: committed.threadFeedEndId,
        notificationRelevant: true,
      });
      // Read convergence must also reach sleeping sessions to remove stale cards.
      try {
        await this.push.enqueueForMessage([
          { userId: accountId, threadFeedEndId: committed.threadFeedEndId },
        ]);
      } catch (error) {
        logger.warn(`Read convergence push hint failed: ${String(error)}`);
      }
    }
    return committed.outcome;
  }
}

function threadNotFound(): BusinessRejection {
  return rejectBusinessCommand(
    'THREAD_NOT_FOUND',
    BusinessCode.THREAD_NOT_FOUND,
    'thread not found',
  );
}

/** Resolve the effective cursor while the caller holds the thread content lock. */
async function resolveReadPositionInTx(
  tx: DatabaseTransaction,
  accountId: number,
  request: MarkReadDto,
  historyInitialization = false,
): Promise<number | undefined> {
  const result = await tx.execute<{
    bound: number;
    lastReadSeq: number;
  }>(sql`
    SELECT visible.bound, s."lastReadSeq"
    FROM "AccountThreadState" s JOIN "MessageThread" t ON t.id = s."threadId"
    JOIN "Account" a ON a.id = s."accountId" AND a.availability = 'AVAILABLE'
    CROSS JOIN LATERAL (
      SELECT LEAST(t."curSeq", COALESCE(s."messageVisibleThroughSeq", t."curSeq"))::integer AS bound
    ) visible
    WHERE s."accountId" = ${accountId} AND s."threadId" = ${request.threadId}`);
  const row = result.rows[0];
  if (!row) return undefined;
  const requestedReadSeq = Math.min(request.localReadHwm, row.bound);
  if (requestedReadSeq !== request.localReadHwm) {
    logger.debug(
      `Clamp read position for account ${accountId}, thread ${request.threadId}: ${request.localReadHwm} -> ${requestedReadSeq} (visible upper boundary)`,
    );
  }
  const effectiveReadSeq = request.force
    ? requestedReadSeq
    : Math.max(row.lastReadSeq, requestedReadSeq);
  return effectiveReadSeq;
}

async function tryApplyReadPositionInTx(
  tx: DatabaseTransaction,
  threadLock: ThreadContentLock,
  accountId: number,
  request: MarkReadDto,
  historyInitialization = false,
): Promise<number | undefined> {
  await requireThreadContentLockInTx(tx, request.threadId, threadLock);
  const localReadHwm = await resolveReadPositionInTx(
    tx,
    accountId,
    request,
    historyInitialization,
  );
  if (localReadHwm === undefined) return undefined;
  const state = await ThreadFeedHeadWriter.readStateInTx(
    tx,
    accountId,
    request.threadId,
  );
  if (!state) throw new Error('Read projection state disappeared while locked');
  const unreadCount = await ThreadFeedHeadWriter.countInTx(
    tx,
    accountId,
    request.threadId,
    state,
    localReadHwm,
    state.messageEndSeq,
  );
  const result = await tx.execute<{ lastReadSeq: number }>(sql`
    UPDATE "AccountThreadState" SET "lastReadSeq" =
      CASE WHEN ${request.force === true} THEN ${localReadHwm}
        ELSE GREATEST("lastReadSeq", ${localReadHwm}) END,
      "unreadCount" = ${unreadCount},
      "unreadRevision" = ${state.currentUnreadRevision},
      "updatedAt" = CURRENT_TIMESTAMP
    WHERE "accountId" = ${accountId} AND "threadId" = ${request.threadId}
    RETURNING "lastReadSeq"`);
  if (!result.rows[0])
    throw new Error('Read projection disappeared during locked update');
  return result.rows[0].lastReadSeq;
}

/** Initialize a reserved history window without treating its not-yet-stored tail
 * as read. Unlike a viewport read, the caller supplies the exact history boundary
 * under the content lock; the gap itself must not raise that boundary. */
export async function initializeHistoryReadPositionInTx(
  tx: DatabaseTransaction,
  threadLock: ThreadContentLock,
  accountId: number,
  localReadHwm: number,
): Promise<number> {
  const result = await tryApplyReadPositionInTx(
    tx,
    threadLock,
    accountId,
    { threadId: threadLock.threadId, localReadHwm },
    true,
  );
  if (result === undefined)
    throw new Error('Expected read-position projection does not exist');
  return result;
}

/** Internal projection writers use this only after establishing that the account owns the thread. */
export async function applyReadPositionInTx(
  tx: DatabaseTransaction,
  threadLock: ThreadContentLock,
  accountId: number,
  request: MarkReadDto,
): Promise<number> {
  const result = await tryApplyReadPositionInTx(
    tx,
    threadLock,
    accountId,
    request,
  );
  if (result === undefined)
    throw new Error('Expected read-position projection does not exist');
  return result;
}
