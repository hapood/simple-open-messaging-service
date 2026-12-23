import type { QuoteChainPage, QuoteChainRequest } from '../../shared/quote-chain.js';
import { pendingOrigin, readQuoteChain } from './quote-chain.js';
import { projectMessageHistoryItems } from '../../shared/message-history-page.js';
import { hydrateAttachmentMetadata } from './attachment-metadata.js';
import { messagePublicationReceipt } from './message-publication.js';
import type { StageMediaResponse } from '../../shared/message-publication.js';
import type { StoredMediaMetadata } from '../upload/stored-media-metadata.js';
import { enqueueDepartureFanoutsInTx } from './account-thread-fanout-task.js';
import { wirePayloadDigest } from '../federation/federated-message-content.js';
import {
  groupState as group,
  groupStateFields,
} from '../group/shared/group-state.js';
import {
  forwardMessage,
  mediaAsset,
  messageAsset,
  message,
  messageThread,
  pendingMedia,
  uploadSession,
  fileSyncProgress,
  federationThreadHistoryRange,
  federationThreadSyncState,
  profileTable,
  accountThreadState,
  relationshipPair,
  account as user,
} from '../database/schema.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  requireThreadContentLockInTx,
  type ThreadContentLock,
} from '../common/locks/thread-content-lock.js';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  gte,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  type Database,
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { ContentType, MessageThreadType } from '../database/enums.js';

import { rawDate } from '../database/raw-result.js';
import { isUniqueViolation } from '../database/database-error.js';
import {
  assembleOutboundContent,
  extractDigests,
  type OutboundFilePayload,
} from '../upload/file-content.js';
import { LinkPreviewService } from '../link-preview/link-preview.service.js';
import { MEDIA_STATUS, type MediaStatus } from '../common/media-status.js';
import { BusinessException } from '../common/business.exception.js';
import { BusinessCode } from '../common/business-code.js';
import { isThreadMutuallyAuthorized } from '../relationship/shared/relationship-authorization.js';
import {
  parseMessageEntities,
  toDisplayText,
} from '../common/message-entity.js';
import { parseSomfpUserMentionEntity } from '../common/account.js';
import { parseTextMessageContent } from '../../shared/text-message-content.js';
import { deriveMessagePreview } from '../../shared/message-preview.js';
import {
  parseMessageContentQuote,
  storedQuoteCoordinate,
  withMessageContentQuote,
} from '../../shared/message-content-quote.js';
import {
  parseSystemMessageContent,
  stringifySystemMessageContent,
  SystemMessageType,
  type SystemMessageInput,
} from './system-message.js';
import { enqueueThreadFanoutInTx } from './thread-fanout-task.js';
import { requireOutboundPendingMedia } from './pending-media-row.js';
import { resolveStoredQuotes } from './quote-reference.js';
import { ThreadPreviewService } from './thread-preview.service.js';
import {
  collectCommittedProfileWork,
  type CommittedProfileMessage,
} from './collect-committed-profile-work.js';
import {
  MESSAGE_PROFILE_WORK_COMMITTED,
  type MessageProfileWorkCommittedEvent,
} from './message-profile-work.event.js';

interface ReplyPreview {
  author: string;
  body: string;
  contentType: ContentType;
  image?: string;
  imageLabel?: string;
  imageIdentity?: string;
  imageSize?: number;
  imageShape?: 'thumbnail' | 'avatar';
}

export type Message = typeof message.$inferSelect;
export interface MessageAuthorAddress {
  account: string;
  namespaceId: number;
}
export type PublicMessage<T extends Message = Message> = Omit<
  T,
  'id' | 'creatorAccount'
> & {
  creator: MessageAuthorAddress;
};
export interface MessageQueryParams {
  skip?: number;
  take?: number;
  orderBy?: { seq: 'asc' | 'desc' };
  cursor?: { threadId_seq: { threadId: number; seq: number } };
  truncateSeq?: number;
}

export interface ClientMessagePageQuery {
  threadId: number;
  after?: number;
  before?: number;
  through?: number;
  take: number;
  anchorSeq?: number;
  anchorNamespaceId?: number;
  anchorOriginSeq?: number;
}

export interface ClientMessageHistoryGap {
  startSeq: number;
  endSeq: number;
  recoverable: boolean;
}

/**
 * Drop the internal BigInt `id` from a Message row. `id` is a global autoincrement — a cross-conversation
 * throughput side-channel whose leaks server-wide volume — so it must never reach a client or
 * federation payload; only the per-thread `seq` is public. Applied at every response/SSE boundary. (The
 * create path needs `id` for the MediaMessage FK, so the row is created in full and the id stripped only
 * on the way out — hence a post-hoc strip rather than a query-level omit on the create.)
 */
export function stripMessageId<
  T extends {
    id: bigint;
    content: string;
    creatorAccount: string | null;
    profileNamespaceId: number;
    publisherNamespaceId: number;
  },
>(
  msg: T,
): Omit<T, 'id' | 'creatorAccount'> & {
  namespaceId: number;
  creator: MessageAuthorAddress;
} {
  const { id, creatorAccount, ...rest } = projectClientMessageContent(msg);
  // The database constraint requires an author even for system messages.
  if (creatorAccount === null) throw new Error('message has no author');
  return {
    ...rest,
    namespaceId: msg.profileNamespaceId,
    creator: {
      account: creatorAccount,
      // The stored subject profile namespace. Clients address the author by
      // this namespace scoped under the row's publisherNamespaceId; rewriting
      // it to the publisher namespace would break roster/member joins for the
      // publisher's own namespace-0 subjects.
      namespaceId: msg.profileNamespaceId,
    },
  };
}

function projectClientMessageContent<
  T extends {
    content: string;
    publisherNamespaceId: number;
  },
>(row: T): T {
  const quote = parseMessageContentQuote(row.content);
  if (!quote) return row;
  const value = JSON.parse(row.content) as Record<string, unknown>;
  const coordinate = storedQuoteCoordinate(quote, row.publisherNamespaceId);
  return {
    ...row,
    content: JSON.stringify({
      ...value,
      quote: {
        namespaceId: coordinate.namespaceId,
        originSeq: coordinate.seq,
      },
    }),
  };
}

/**
 * Derive the short conversation-list preview for a message, by content type. Mirrored by a SQL CASE
 * over content types (the one-shot conversation-preview backfill); keep them in sync when
 * content types change. Text is whitespace-collapsed + trimmed so a multiline message renders on one line.
 */
export function derivePreview(type: ContentType, content: string): string {
  return deriveMessagePreview(type, content, toDisplayText);
}

/**
 * Message read/write data layer.
 *
 * Friendship state-machine logic formerly lived here; it has moved to FriendshipService (on the new
 * Friendship model). This service now deals with Message rows and thread content heads.
 * Membership authorization (is the caller an active AccountThreadState of this thread?)
 * is handled by AccountThreadStateService in the controllers before write/query is called.
 */
@Injectable()
export class MessageService {
  private readonly logger = new Logger(MessageService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly linkPreview: LinkPreviewService,
    private readonly previews: ThreadPreviewService,
    private readonly events?: EventEmitter2,
  ) {}

  private async queryRaw<T extends object[]>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T> {
    return (await this.database.db.execute(sql(strings, ...values))).rows as T;
  }

  private joinSql(values: readonly unknown[]): SQL {
    return sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    );
  }

  private async publishCommittedProfileWork(
    committed: PublicMessage,
  ): Promise<void> {
    const publicCreator = committed.creator;
    if (!publicCreator) return;
    const creator = {
      account: publicCreator.account,
      profileNamespaceId: publicCreator.namespaceId,
      profileRev: committed.profileRev,
    };
    const [thread] = await this.database.db
      .select({
        type: messageThread.type,
        groupAccount: messageThread.groupAccount,
      })
      .from(messageThread)
      .where(eq(messageThread.id, committed.threadId))
      .limit(1);
    if (!thread) return;
    const messages: CommittedProfileMessage[] =
      thread.type === MessageThreadType.GROUP
        ? [
            {
              threadType: 'GROUP',
              publisherNamespaceId: committed.publisherNamespaceId,
              groupAccount: thread.groupAccount!,
              threadId: committed.threadId,
              seq: committed.seq,
              creator,
              contentType: committed.contentType,
              content: committed.content,
              isDeleted: committed.isDeleted,
              localState: committed.localState,
            },
          ]
        : [
            {
              threadType: 'P2P',
              publisherNamespaceId: committed.publisherNamespaceId,
              threadId: committed.threadId,
              seq: committed.seq,
              creator,
              contentType: committed.contentType,
              content: committed.content,
              isDeleted: committed.isDeleted,
              localState: committed.localState,
            },
          ];
    const work = collectCommittedProfileWork(messages);
    if (work.demands.length === 0 && work.evidenceProjections.length === 0)
      return;
    this.events?.emit(MESSAGE_PROFILE_WORK_COMMITTED, {
      demands: work.demands,
      evidenceProjections: work.evidenceProjections,
    } satisfies MessageProfileWorkCommittedEvent);
  }

  private async localAuthor(userId: number): Promise<{
    account: string;
    namespaceId: number;
  }> {
    const author = await this.database.db.query.account.findFirst({
      where: and(eq(user.id, userId), eq(user.namespaceId, 0)),
      columns: { account: true, namespaceId: true },
    });
    if (!author) throw new Error('message author does not exist');
    return author;
  }

  async isAuthoredBy(
    creator: MessageAuthorAddress | null,
    userId: number,
  ): Promise<boolean> {
    if (creator === null) return false;
    const author = await this.localAuthor(userId);
    return (
      creator.account === author.account &&
      creator.namespaceId === author.namespaceId
    );
  }

  private async requireSendOwner(
    published: PublicMessage,
    userId: number,
    threadId: number,
  ): Promise<PublicMessage> {
    if (
      published.threadId !== threadId ||
      !(await this.isAuthoredBy(published.creator, userId))
    ) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'invalid clientMessageId',
      );
    }
    return published;
  }

  findByClientMessageId(clientMessageId: string) {
    return this.database.db.query.message
      .findFirst({ where: eq(message.clientMessageId, clientMessageId) })
      .then((row) => (row ? stripMessageId(row) : null));
  }

  /**
   * Append a message and admit its delivery work atomically. Sending does not advance read;
   * the unread eligibility predicate excludes the sender's own message independently.
   * Returns the Message MINUS its internal `id`: the BigInt global PK is a cross-conversation throughput
   * side-channel and must never leave the server — only the per-thread `seq` is public.
   *
   * Idempotent when a clientMessageId is supplied: a retried send (network blip after the server
   * committed) returns the ORIGINAL Message row instead of creating a duplicate. The partial unique
   * index on Message.clientMessageId is the dedup authority; the pre-check avoids throwing in the
   * common serial-retry case and the P2002 branch wins the concurrent-retry race (the interactive tx
   * is poisoned by the error, so the re-fetch runs on the root client).
   *
   * seq is allocated atomically from MessageThread.curSeq (`curSeq = curSeq + 1`, read back) inside the
   * tx — Postgres row-locks the MessageThread row until commit, so concurrent sends to the SAME thread
   * serialize (a brief wait, never an error) and each gets a distinct, gapless-modulo-rollback value.
   * No MAX() aggregate and no retry loop: the row lock IS the allocation authority. A message in a
   * locally authoritative thread starts with originSeq = seq. A message which must be accepted into
   * a remote P2P authority starts with NULL: the unique
   * (threadId, publisherNamespaceId, originSeq) index reserves origin coordinates for confirmed
   * values, and a provisional local seq could collide with another row's confirmed coordinate. A
   * self-authored message-feed receipt writes the remote publisher's coordinate and
   * originServerTime later.
   */
  async writeMsgToThread(
    userId: number,
    threadId: number,
    content: string,
    type: ContentType,
    clientMessageId?: string,
    forwardBundleId?: bigint | ((tx: DatabaseTransaction) => Promise<bigint>),
    beforeMessageCreate?: (tx: DatabaseTransaction) => Promise<void>,
    quoteVisibility?: {
      clearedThroughSeq?: number | null;
      hideCreators?: MessageAuthorAddress[];
    },
    quoteTargetSeq?: number,
  ): Promise<PublicMessage> {
    if (clientMessageId !== undefined) {
      const existing = await this.findByClientMessageId(clientMessageId);
      if (existing !== null)
        return this.requireSendOwner(existing, userId, threadId);
    }
    try {
      const created = await this.previews.commitMessage(
        threadId,
        async (tx) => {
          if (beforeMessageCreate) await beforeMessageCreate(tx);
          // Atomic per-thread seq allocation: increment curSeq and read back the new value. The row lock
          // held to commit serializes concurrent sends to this thread (a brief wait, never an error) and
          // keeps curSeq == MAX(seq) by construction — no MAX() aggregate, no allocation race, no retry.
          // curSeq is the last allocated sequence and defaults to the pre-first cursor 0, so the
          // first message gets seq 1. Implementations may retain a larger watermark after migration.
          const [{ curSeq: seq }] = await tx
            .update(messageThread)
            .set({ curSeq: sql`${messageThread.curSeq} + 1` })
            .where(eq(messageThread.id, threadId))
            .returning({ curSeq: messageThread.curSeq });
          // The thread-row update above is also the relationship leave lock.
          // Re-check membership after acquiring it so a concurrent unfriend can
          // never commit between the HTTP guard and the actual message insert.
          const [writeAccess] = await tx
            .select({
              type: messageThread.type,
              authorityNamespaceId: messageThread.authorityNamespaceId,
              creatorAccount: user.account,
              profileRev: user.defaultProfileRev,
              remoteNamespaceId: relationshipPair.endpointBNamespaceId,
            })
            .from(messageThread)
            .innerJoin(
              accountThreadState,
              and(
                eq(accountThreadState.threadId, messageThread.id),
                eq(accountThreadState.accountId, userId),
              ),
            )
            .innerJoin(user, eq(user.id, userId))
            .leftJoin(
              relationshipPair,
              and(
                eq(relationshipPair.threadId, messageThread.id),
                eq(relationshipPair.kind, 'P2P'),
              ),
            )
            .where(eq(messageThread.id, threadId))
            .limit(1);
          if (
            !writeAccess ||
            !(await isThreadMutuallyAuthorized(tx, userId, threadId))
          ) {
            throw new BusinessException(
              writeAccess?.type === MessageThreadType.GROUP
                ? BusinessCode.GROUP_FORBIDDEN
                : BusinessCode.FRIEND_NOT_FOUND,
              'conversation is read-only',
            );
          }
          const textContent =
            type === ContentType.PURE_TEXT
              ? parseTextMessageContent(content)
              : null;
          if (type === ContentType.PURE_TEXT && !textContent) {
            throw new BusinessException(
              BusinessCode.VALIDATION_FAILED,
              'invalid text message content',
            );
          }
          if (textContent) {
            for (const segment of parseMessageEntities(textContent.text)) {
              if (segment.kind !== 'entity' || segment.entityType !== 'user')
                continue;
              if (!parseSomfpUserMentionEntity(segment.entityId)) {
                throw new BusinessException(
                  BusinessCode.VALIDATION_FAILED,
                  'user mention must use a valid namespace/account entity',
                );
              }
            }
          }
          if (
            type === ContentType.SYSTEM &&
            !parseSystemMessageContent(content)
          ) {
            throw new BusinessException(
              BusinessCode.VALIDATION_FAILED,
              'invalid system message content',
            );
          }
          const contentQuote = parseMessageContentQuote(content);
          if (contentQuote?.originSeq !== undefined) {
            throw new BusinessException(
              BusinessCode.VALIDATION_FAILED,
              'local quote target must use a thread sequence',
            );
          }
          const resolvedQuoteSeq = quoteTargetSeq ?? contentQuote?.seq;
          if (
            resolvedQuoteSeq !== undefined &&
            (!Number.isSafeInteger(resolvedQuoteSeq) ||
              resolvedQuoteSeq <= 0 ||
              resolvedQuoteSeq >= Number.MAX_SAFE_INTEGER)
          ) {
            throw new BusinessException(
              BusinessCode.VALIDATION_FAILED,
              'quote target must be a positive thread sequence',
            );
          }
          const quoteTarget =
            resolvedQuoteSeq === undefined
              ? null
              : await tx.query.message.findFirst({
                  where: and(
                    eq(message.threadId, threadId),
                    eq(message.seq, resolvedQuoteSeq),
                  ),
                });
          if (resolvedQuoteSeq !== undefined && !quoteTarget) {
            throw new BusinessException(
              BusinessCode.NOT_FOUND,
              'quoted message not found',
            );
          }
          if (quoteTarget?.payloadDigest === null) {
            throw new Error('quoted message has no payload digest');
          }
          if (
            quoteTarget &&
            (quoteTarget.isDeleted ||
              quoteTarget.contentType === ContentType.SYSTEM ||
              (quoteVisibility?.clearedThroughSeq !== null &&
                quoteVisibility?.clearedThroughSeq !== undefined &&
                quoteTarget.seq <= quoteVisibility.clearedThroughSeq))
          ) {
            throw new BusinessException(
              BusinessCode.NOT_FOUND,
              'quoted message not found',
            );
          }
          const quoteDigest = quoteTarget?.payloadDigest;
          let storedContent = content;
          if (resolvedQuoteSeq !== undefined) {
            storedContent = withMessageContentQuote(content, {
              seq: resolvedQuoteSeq,
              digest: quoteDigest ?? undefined,
            });
          }

          const messageDigests = extractDigests(storedContent);
          const messageAssetRows = messageDigests.length
            ? await tx
                .select({ digest: mediaAsset.digest, bytes: mediaAsset.bytes })
                .from(mediaAsset)
                .where(inArray(mediaAsset.digest, messageDigests))
            : [];
          const payloadAssets = messageAssetRows.map((asset) => ({
            digest: asset.digest,
            bytes: Number(asset.bytes),
          }));
          const [msg] = await tx
            .insert(message)
            .values({
              content: storedContent,
              contentType: type,
              threadId,
              creatorAccount: writeAccess.creatorAccount,
              profileRev: writeAccess.profileRev,
              clientMessageId,
              seq,
              originSeq:
                writeAccess.authorityNamespaceId > 0 ||
                (writeAccess.type === MessageThreadType.P2P &&
                  (writeAccess.remoteNamespaceId ?? 0) > 0)
                  ? null
                  : seq,
              payloadDigest: wirePayloadDigest(
                type,
                storedContent,
                payloadAssets,
                quoteDigest,
              ),
              federationPayloadVerification: 'VERIFIED',
              localState: 'READY',
              updatedAt: new Date(),
            })
            .returning();
          if (type === ContentType.FORWARD) {
            const localBundleId =
              typeof forwardBundleId === 'function'
                ? await forwardBundleId(tx)
                : forwardBundleId;
            if (localBundleId === undefined) {
              throw new Error('FORWARD message requires forwardBundleId');
            }
            await tx
              .insert(forwardMessage)
              .values({ messageId: msg.id, bundleId: localBundleId });
          }
          await tx
            .update(messageThread)
            .set({
              updatedAt: new Date(),
            })
            .where(eq(messageThread.id, threadId));
          // Per-object media authz: record the CAS digest this message references so the /uploads/cas/*
          // gate can authorize readers against thread membership (one indexed row). One message carries
          // one media (MediaMessage is 1:1). PURE_TEXT/
          // INVITE reference no media.
          if (
            type === ContentType.IMAGE ||
            type === ContentType.FILE ||
            type === ContentType.VIDEO ||
            type === ContentType.AUDIO ||
            type === ContentType.LINK ||
            type === ContentType.CONTACT_CARD ||
            type === ContentType.GALLERY
          ) {
            const digests = extractDigests(storedContent);
            if (digests.length) {
              await tx.insert(messageAsset).values(
                digests.map((digest) => ({
                  messageId: msg.id,
                  threadId,
                  digest,
                })),
              );
            }
          }
          // Strip the internal BigInt id — a throughput side-channel that must never be serialized.
          // (msg.id is consumed above for the MediaMessage FK; the strip is the LAST use of the full row.)
          return stripMessageId(msg);
        },
      );
      await this.publishCommittedProfileWork(created);
      return created;
    } catch (e) {
      // seq allocation cannot P2002 (the row lock serializes it), so the only unique-violation path is a
      // concurrent RETRY of the same send (same clientMessageId): another request inserted it first.
      // Return theirs rather than surfacing the error. (The interactive tx is poisoned, so the re-fetch
      // runs on the root client.)
      if (isUniqueViolation(e) && clientMessageId !== undefined) {
        const winner = await this.findByClientMessageId(clientMessageId);
        if (winner !== null)
          return this.requireSendOwner(winner, userId, threadId);
      }
      throw e;
    }
  }

  /** Local server notification; content identifies event participants independently of its sender. */
  async writeSystemMessageInTx(
    tx: DatabaseTransaction,
    threadId: number,
    event: SystemMessageInput,
    options?: { threadLock?: ThreadContentLock },
  ): Promise<{ message: PublicMessage; messageId: bigint }> {
    const threadLock = await requireThreadContentLockInTx(
      tx,
      threadId,
      options?.threadLock,
    );
    const content = stringifySystemMessageContent(event);
    const [{ curSeq: seq }] = await tx
      .update(messageThread)
      .set({ curSeq: sql`${messageThread.curSeq} + 1` })
      .where(eq(messageThread.id, threadId))
      .returning({
        curSeq: messageThread.curSeq,
      });
    const [stored] = await tx
      .insert(message)
      .values({
        content,
        contentType: ContentType.SYSTEM,
        creatorAccount: '$system',
        profileNamespaceId: 0,
        publisherNamespaceId: 0,
        threadId,
        seq,
        updatedAt: new Date(),
      })
      .returning();
    await tx
      .update(messageThread)
      .set({
        updatedAt: new Date(),
      })
      .where(eq(messageThread.id, threadId));
    // System rows share the regular account preview window.
    // Admission remains atomic with the relationship mutation and its boundaries.
    await enqueueThreadFanoutInTx(tx, threadLock, {
      threadId,
      messageEndSeq: seq,
    });
    if (event.type === SystemMessageType.FRIEND_REMOVED) {
      await enqueueDepartureFanoutsInTx(
        tx,
        threadLock,
        {
          threadId,
          messageEndSeq: seq,
        },
        'P2P',
        undefined,
      );
    } else if (event.type === SystemMessageType.GROUP_LEFT) {
      for (const member of event.members) {
        await enqueueDepartureFanoutsInTx(
          tx,
          threadLock,
          {
            threadId,
            messageEndSeq: seq,
          },
          'GROUP',
          {
            account: member.account,
            namespaceId: member.profileNamespaceId,
          },
        );
      }
    }
    return { message: stripMessageId(stored), messageId: stored.id };
  }

  async writeSystemMessage(
    threadId: number,
    event: SystemMessageInput,
  ): Promise<PublicMessage> {
    const result = await this.database.db.transaction((tx) =>
      this.writeSystemMessageInTx(tx, threadId, event),
    );
    await this.publishCommittedProfileWork(result.message);
    return result.message;
  }

  /** Best-effort decoration after the authoritative state transaction has committed. */
  async tryWriteSystemMessage(
    threadId: number,
    event: SystemMessageInput,
  ): Promise<PublicMessage | null> {
    try {
      return await this.writeSystemMessage(threadId, event);
    } catch (error) {
      this.logger.error(
        `failed to write local system message ${event.type} for thread ${threadId}: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return null;
    }
  }

  /**
   * Stage a LOCAL media send BEFORE any file is uploaded (Phase 7): create a PendingMedia(pending) row
   * carrying the message-level contentType + the batch's `fileCnt` (1 for single-file types, N for
   * GALLERY). No Message, no seq, no fan-out — the message is invisible until the batch commit
   * ({@link commitOutboundBatch}) runs after every file of the batch has landed. Per-file
   * display metadata (w/h, duration) is NOT staged here — it rides with each upload part.
   *
   * Creating the staging row FIRST (before any file write) is the orphan-safety guarantee: a crash
   * between staging and upload always leaves an attributable record, never the unattributed orphan the
   * old upload-then-send order produced (a file on disk with no idea who it was for). The CAS url is
   * NOT stored here — it is injected at promote from the server's own saveCas digest, so the real
   * Message.content URL is never client-supplied.
   *
   * Quota is charged per uploaded FILE (at upload time, by detected family), NOT here — staging is
   * free, so a stage that never uploads consumes no daily count. Idempotent by clientMessageId: a
   * retried send-media resumes the same stage (a retry must not reset an in-flight stage). If
   * clientMessageId already committed a Message, the send already completed → return as-is.
   */
  async stageMedia(
    userId: number,
    threadId: number,
    contentType: ContentType,
    clientMessageId: string,
    fileCnt = 1,
    quoteTargetSeq?: number,
  ): Promise<StageMediaResponse> {
    const author = await this.localAuthor(userId);
    const committed = await this.database.db.query.message.findFirst({
      where: eq(message.clientMessageId, clientMessageId),
      columns: {
        creatorAccount: true,
        profileNamespaceId: true,
        publisherNamespaceId: true,
        threadId: true,
        seq: true,
        clientMessageId: true,
        contentType: true,
      },
    });
    if (committed) {
      if (
        committed.creatorAccount !== author.account ||
        committed.profileNamespaceId !== author.namespaceId ||
        committed.threadId !== threadId ||
        !new Set<ContentType>([
          ContentType.IMAGE,
          ContentType.FILE,
          ContentType.VIDEO,
          ContentType.AUDIO,
          ContentType.GALLERY,
        ]).has(committed.contentType)
      ) {
        throw new BusinessException(
          BusinessCode.VALIDATION_FAILED,
          'invalid clientMessageId',
        );
      }
      return {
        status: 'PUBLISHED',
        clientMessageId,
        message: messagePublicationReceipt(committed),
      };
    }
    const existingRow = await this.database.db.query.pendingMedia.findFirst({
      where: eq(pendingMedia.clientMessageId, clientMessageId),
    });
    const existing = existingRow
      ? requireOutboundPendingMedia(existingRow)
      : undefined;
    if (!existing) {
      try {
        await this.database.db.transaction(async (tx) => {
          await tx.insert(pendingMedia).values({
            threadId,
            creatorAccount: author.account,
            clientMessageId,
            publisherNamespaceId: author.namespaceId,
            contentType,
            content: JSON.stringify(
              quoteTargetSeq === undefined
                ? {}
                : { _quoteTargetSeq: quoteTargetSeq },
            ),
            fileCnt,
            updatedAt: new Date(),
          });
        });
        return { status: 'STAGED', clientMessageId };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const winnerRow = await this.database.db.query.pendingMedia.findFirst({
          where: eq(pendingMedia.clientMessageId, clientMessageId),
        });
        const winner = winnerRow
          ? requireOutboundPendingMedia(winnerRow)
          : undefined;
        if (
          !winner ||
          winner.creatorAccount !== author.account ||
          winner.publisherNamespaceId !== author.namespaceId ||
          winner.threadId !== threadId ||
          winner.contentType !== contentType
        ) {
          throw new BusinessException(
            BusinessCode.VALIDATION_FAILED,
            'invalid clientMessageId',
          );
        }
        return { status: 'STAGED', clientMessageId };
      }
    }
    if (
      existing.creatorAccount !== author.account ||
      existing.publisherNamespaceId !== author.namespaceId ||
      existing.threadId !== threadId ||
      existing.contentType !== contentType
    ) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'invalid clientMessageId',
      );
    }
    return { status: 'STAGED', clientMessageId };
  }

  /** Align the staged message type with the detected attachment family, including FILE→media
   * promotion and IMAGE→FILE fallback for formats that cannot inline-render.
   * Valid only for N=1, where no sibling part can race the contentType swap. */
  async updateStagedContentType(
    pendingMediaId: bigint,
    userId: number,
    contentType: ContentType,
  ): Promise<void> {
    const author = await this.localAuthor(userId);
    const stage = await this.database.db.query.pendingMedia.findFirst({
      where: and(
        eq(pendingMedia.id, pendingMediaId),
        eq(pendingMedia.creatorAccount, author.account),
        eq(pendingMedia.publisherNamespaceId, author.namespaceId),
      ),
      columns: { id: true, fileCnt: true, contentType: true, status: true },
    });
    if (
      !stage ||
      stage.status !== 'pending' ||
      stage.fileCnt !== 1 ||
      contentType === stage.contentType
    ) {
      return;
    }
    await this.database.db
      .update(pendingMedia)
      .set({ contentType, updatedAt: new Date() })
      .where(
        and(eq(pendingMedia.id, stage.id), eq(pendingMedia.status, 'pending')),
      );
  }

  /** Resolve replay only from the exact owned task set, never from a client request identifier. */
  private async committedUploadMessage(
    items: ReadonlyArray<{ sessionId: bigint; digest: string }>,
    userId: number | undefined,
  ): Promise<PublicMessage | null> {
    const tasks = await this.database.db.query.uploadSession.findMany({
      where: inArray(
        uploadSession.id,
        items.map((item) => item.sessionId),
      ),
      columns: {
        id: true,
        creatorId: true,
        digest: true,
        messageId: true,
        status: true,
      },
    });
    if (
      tasks.length !== items.length ||
      items.some((item) => {
        const task = tasks.find((task) => task.id === item.sessionId);
        return (
          !task ||
          task.digest !== item.digest ||
          (userId !== undefined && task.creatorId !== userId)
        );
      }) ||
      new Set(tasks.map((task) => task.creatorId)).size !== 1
    ) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'invalid upload task ownership or digest',
      );
    }
    if (
      tasks.every(
        (task) => task.messageId === null && task.status !== 'COMPLETED',
      )
    )
      return null;
    const messageId = tasks[0].messageId;
    if (
      messageId === null ||
      tasks.some(
        (task) => task.messageId !== messageId || task.status !== 'COMPLETED',
      )
    ) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'upload tasks do not share a committed message',
      );
    }
    const committed = await this.database.db.query.message.findFirst({
      where: eq(message.id, messageId),
    });
    if (!committed) {
      throw new BusinessException(
        BusinessCode.NOT_FOUND,
        'committed upload message is missing',
      );
    }
    return stripMessageId(committed);
  }

  /**
   * Batch-commit model for the resumable path (replaces the per-file FSP barrier): the caller (the
   * upload domain) has verified every staged part, moved the bytes into the CAS shard tree, and
   * passes the per-file payloads ordered by position. This method owns the single database
   * transaction that turns the staged message into a real Message: exclusive stage claim,
   * membership check, seq allocation, Message + messageAsset rows, the MediaAsset liveness claims,
   * and the fan-out enqueue. Idempotent: a retry that finds the Message already committed returns
   * it with newlyPromoted=false. Missing staging without a committed task result is an error.
   */
  async commitOutboundBatch(
    pendingMediaId: bigint,
    userId: number | undefined,
    items: Array<{
      sessionId: bigint;
      digest: string;
      payload: OutboundFilePayload;
    }>,
  ): Promise<{ message: PublicMessage; newlyPromoted: boolean }> {
    if (
      items.length === 0 ||
      new Set(items.map((item) => item.sessionId)).size !== items.length
    ) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'commit requires distinct upload tasks',
      );
    }
    const committed = await this.committedUploadMessage(items, userId);
    if (committed) return { message: committed, newlyPromoted: false };
    // Task and stage ownership are checked independently. Client request identifiers
    // are message idempotency metadata, never the upload-to-stage association.
    const author = userId !== undefined ? await this.localAuthor(userId) : null;
    const stageRow = await this.database.db.query.pendingMedia.findFirst({
      where: author
        ? and(
            eq(pendingMedia.id, pendingMediaId),
            eq(pendingMedia.creatorAccount, author.account),
            eq(pendingMedia.publisherNamespaceId, author.namespaceId),
          )
        : eq(pendingMedia.id, pendingMediaId),
    });
    const stage = stageRow ? requireOutboundPendingMedia(stageRow) : undefined;
    if (!stage || stage.status !== 'pending') {
      const winner = await this.committedUploadMessage(items, userId);
      if (winner) return { message: winner, newlyPromoted: false };
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'upload stage is missing or not ready for commit',
      );
    }
    if (items.length !== stage.fileCnt) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'batch does not match the staged file count',
      );
    }
    const unboundContent = assembleOutboundContent(
      stage.contentType,
      items.map((item) => item.payload),
    );
    let created: PublicMessage | null = null;
    try {
      created = await this.previews.commitMessage(
        stage.threadId,
        async (tx) => {
          // Physical deletion follows message publication. FOR UPDATE is required here to
          // exclude FK admissions of new upload parts until ownership is transferred and the
          // stage is deleted; a non-key lock would still allow those admissions.
          const lockedStage = await tx.execute(sql`
            SELECT id FROM "PendingMedia"
            WHERE id = ${stage.id} AND status = 'pending' FOR UPDATE
          `);
          if (lockedStage.rows.length === 0) return null;
          const creator = await tx.query.account.findFirst({
            where: and(
              eq(user.account, stage.creatorAccount),
              eq(user.namespaceId, stage.publisherNamespaceId),
            ),
            columns: { id: true },
          });
          if (!creator)
            throw new Error('local staged message author is missing');
          const creatorUserId = creator.id;
          const [participant] = await tx
            .select({
              type: messageThread.type,
              authorityNamespaceId: messageThread.authorityNamespaceId,
              dissolvedAt: groupStateFields.dissolvedAt,
              remoteNamespaceId: relationshipPair.endpointBNamespaceId,
            })
            .from(accountThreadState)
            .innerJoin(
              messageThread,
              eq(messageThread.id, accountThreadState.threadId),
            )
            .leftJoin(group, eq(group.id, messageThread.id))
            .leftJoin(
              relationshipPair,
              and(
                eq(relationshipPair.threadId, messageThread.id),
                eq(relationshipPair.kind, 'P2P'),
              ),
            )
            .where(
              and(
                eq(accountThreadState.accountId, creatorUserId),
                eq(accountThreadState.threadId, stage.threadId),
              ),
            )
            .limit(1);
          if (
            !participant ||
            !(await isThreadMutuallyAuthorized(
              tx,
              creatorUserId,
              stage.threadId,
            ))
          ) {
            throw new BusinessException(
              participant?.type === MessageThreadType.P2P
                ? BusinessCode.FRIEND_NOT_FOUND
                : BusinessCode.GROUP_FORBIDDEN,
              'conversation is read-only',
            );
          }
          if (participant.dissolvedAt != null) {
            throw new BusinessException(
              BusinessCode.GROUP_DISSOLVED,
              'group has been dissolved',
            );
          }
          const [{ curSeq: seq }] = await tx
            .update(messageThread)
            .set({ curSeq: sql`${messageThread.curSeq} + 1` })
            .where(eq(messageThread.id, stage.threadId))
            .returning({ curSeq: messageThread.curSeq });
          if (
            !(await isThreadMutuallyAuthorized(
              tx,
              creatorUserId,
              stage.threadId,
            ))
          ) {
            throw new BusinessException(
              participant.type === MessageThreadType.P2P
                ? BusinessCode.FRIEND_NOT_FOUND
                : BusinessCode.GROUP_FORBIDDEN,
              'conversation is read-only',
            );
          }
          const stageMetadata = JSON.parse(stage.content) as {
            _quoteTargetSeq?: unknown;
          };
          const stagedQuoteSeq = stageMetadata._quoteTargetSeq;
          let content = unboundContent;
          let quoteDigest: string | undefined;
          if (stagedQuoteSeq !== undefined) {
            if (
              !Number.isSafeInteger(stagedQuoteSeq) ||
              Number(stagedQuoteSeq) < 1
            ) {
              throw new BusinessException(
                BusinessCode.VALIDATION_FAILED,
                'invalid quoted message sequence',
              );
            }
            const quoteTarget = await tx.query.message.findFirst({
              where: and(
                eq(message.threadId, stage.threadId),
                eq(message.seq, Number(stagedQuoteSeq)),
              ),
            });
            const [clearBoundary] = await tx
              .select({ clearedSeq: messageThread.clearedSeq })
              .from(messageThread)
              .where(eq(messageThread.id, stage.threadId));
            if (
              !quoteTarget ||
              quoteTarget.isDeleted ||
              quoteTarget.contentType === ContentType.SYSTEM ||
              quoteTarget.payloadDigest === null ||
              (clearBoundary?.clearedSeq !== null &&
                clearBoundary?.clearedSeq !== undefined &&
                quoteTarget.seq <= clearBoundary.clearedSeq)
            ) {
              throw new BusinessException(
                BusinessCode.NOT_FOUND,
                'quoted message not found',
              );
            }
            quoteDigest = quoteTarget.payloadDigest;
            content = withMessageContentQuote(content, {
              seq: Number(stagedQuoteSeq),
              digest: quoteDigest,
            });
          }
          const stagedAssets = items.map((item) => ({
            digest: item.digest,
            bytes: Number(item.payload.size),
            meta: item.payload.localMeta,
          }));
          // Durable liveness claim, asserted in the SAME transaction as the Message: the bytes are
          // already in the shard tree (the caller's idempotent move phase landed them), so the row
          // may only be written here — never before the message it serves exists. Mirrors
          // MediaAssetService.publishReady (idempotent upsert with dedup resurrection).
          for (const asset of stagedAssets) {
            await tx
              .insert(mediaAsset)
              .values({
                digest: asset.digest,
                bytes: BigInt(asset.bytes),
                meta: asset.meta,
                isDeleted: false,
              })
              .onConflictDoUpdate({
                target: mediaAsset.digest,
                set: {
                  bytes: BigInt(asset.bytes),
                  meta: asset.meta,
                  isDeleted: false,
                  createdAt: sql`CURRENT_TIMESTAMP`,
                },
              });
          }
          const [msg] = await tx
            .insert(message)
            .values({
              content,
              contentType: stage.contentType,
              threadId: stage.threadId,
              creatorAccount: stage.creatorAccount,
              profileNamespaceId: stage.publisherNamespaceId,
              profileRev: sql`(
              SELECT account."defaultProfileRev" FROM "Account" account
              WHERE account.account = ${stage.creatorAccount}
                AND account."namespaceId" = ${stage.publisherNamespaceId}
              LIMIT 1
            )`,
              clientMessageId: stage.clientMessageId,
              seq,
              originSeq:
                participant.authorityNamespaceId > 0 ||
                (participant.type === MessageThreadType.P2P &&
                  (participant.remoteNamespaceId ?? 0) > 0)
                  ? null
                  : seq,
              payloadDigest: wirePayloadDigest(
                stage.contentType,
                content,
                stagedAssets,
                quoteDigest,
              ),
              federationPayloadVerification: 'VERIFIED',
              localState: 'READY',
              updatedAt: new Date(),
            })
            .returning();
          await tx
            .update(messageThread)
            .set({
              updatedAt: new Date(),
            })
            .where(eq(messageThread.id, stage.threadId));
          // Insert EVERY referenced digest (1 for single-file, N for GALLERY) — the authz rows must
          // cover each digest referenced by the assembled content.
          const digests = extractDigests(content);
          if (digests.length) {
            await tx.insert(messageAsset).values(
              digests.map((digest) => ({
                messageId: msg.id,
                threadId: stage.threadId,
                digest,
              })),
            );
          }
          // Transfer ownership before removing temporary staging. Both operations roll back
          // with the message and its assets if any later transaction work fails.
          for (const item of items) {
            const completed = await tx
              .update(uploadSession)
              .set({
                messageId: msg.id,
                pendingMediaId: null,
                status: 'COMPLETED',
                errorReason: null,
                completedAt: new Date(),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(uploadSession.id, item.sessionId),
                  eq(uploadSession.pendingMediaId, stage.id),
                  eq(uploadSession.creatorId, creatorUserId),
                  eq(uploadSession.digest, item.digest),
                ),
              )
              .returning({ id: uploadSession.id });
            if (completed.length !== 1) {
              throw new BusinessException(
                BusinessCode.VALIDATION_FAILED,
                'upload task does not belong to the staged message',
              );
            }
          }
          await tx.delete(pendingMedia).where(eq(pendingMedia.id, stage.id));
          return stripMessageId(msg);
        },
      );
    } catch (e) {
      // Concurrent retry race (P2002 on clientMessageId) → return the winner rather than surfacing.
      if (isUniqueViolation(e)) {
        const winner = await this.committedUploadMessage(items, userId);
        if (winner !== null) return { message: winner, newlyPromoted: false };
      }
      throw e;
    }
    if (created === null) {
      // Re-read after the lock wait/transaction, when a concurrent winner is visible.
      const winner = await this.committedUploadMessage(items, userId);
      if (winner) return { message: winner, newlyPromoted: false };
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'upload stage disappeared without a committed message',
      );
    }
    await this.publishCommittedProfileWork(created);
    return { message: created, newlyPromoted: true };
  }

  private async clientMessageScope(
    tx: DatabaseTransaction,
    userId: number,
    threadId: number,
  ) {
    const [scope] = await tx
      .select({
        clearedSeq: messageThread.clearedSeq,
        visibleThroughSeq: accountThreadState.messageVisibleThroughSeq,
        currentEnd: messageThread.curSeq,
        blocked: accountThreadState.blocked,
        threadType: messageThread.type,
        authorityNamespaceId: messageThread.authorityNamespaceId,
      })
      .from(accountThreadState)
      .innerJoin(
        messageThread,
        eq(messageThread.id, accountThreadState.threadId),
      )
      .where(
        and(
          eq(accountThreadState.accountId, userId),
          eq(accountThreadState.threadId, threadId),
        ),
      )
      .limit(1);
    if (!scope)
      throw new BusinessException(
        BusinessCode.THREAD_NOT_FOUND,
        `no thread [${threadId}]`,
      );

    const lower = scope.clearedSeq ?? 0;
    const upper =
      Math.min(scope.currentEnd, scope.visibleThroughSeq ?? scope.currentEnd) +
      1;
    return { scope, lower, upper };
  }

  async queryQuoteChain(
    userId: number,
    request: QuoteChainRequest,
  ): Promise<QuoteChainPage<PublicMessage & { mediaStatus: MediaStatus }>> {
    const { threadId } = request;
    const page = await this.database.db.transaction(
      async (tx) => {
        const { scope, lower, upper } = await this.clientMessageScope(
          tx,
          userId,
          threadId,
        );
        const visibility = {
          lower,
          upper,
          blocked: scope.threadType === MessageThreadType.P2P && scope.blocked,
        };
        return readQuoteChain(
          request,
          visibility,
          (target) =>
            tx.query.message.findFirst({
              where: and(
                eq(message.threadId, threadId),
                target.kind === 'local' || target.namespaceId === 0
                  ? eq(
                      message.seq,
                      target.kind === 'local' ? target.seq : target.originSeq,
                    )
                  : and(
                      eq(message.publisherNamespaceId, target.namespaceId),
                      eq(message.originSeq, target.originSeq),
                    ),
              ),
            }),
          async ({ namespaceId, originSeq }) => {
            const ranges = federationThreadHistoryRange;
            const range = await tx.query.federationThreadHistoryRange.findFirst(
              {
                where: and(
                  eq(ranges.threadId, threadId),
                  eq(ranges.namespaceId, namespaceId),
                  lt(ranges.leftExclusive, originSeq),
                  gte(ranges.rightInclusive, originSeq),
                ),
                columns: { state: true, messageSeqOffset: true },
              },
            );
            if (range) return pendingOrigin(originSeq, visibility, range);
            const forward =
              scope.threadType === MessageThreadType.GROUP &&
              scope.authorityNamespaceId === 0;
            const state = forward
              ? await tx.query.federationThreadSyncState.findFirst({
                  where: and(
                    eq(federationThreadSyncState.threadId, threadId),
                    eq(federationThreadSyncState.namespaceId, namespaceId),
                  ),
                  columns: { messageProcessedThroughSeq: true },
                })
              : undefined;
            return pendingOrigin(
              originSeq,
              visibility,
              range,
              state?.messageProcessedThroughSeq,
            );
          },
        );
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    const messages = await this.attachMediaStatus(
      page.items.flatMap((item) =>
        item.kind === 'message' ? [item.message] : [],
      ),
    );
    return {
      items: page.items.map((item, index) =>
        item.kind === 'message'
          ? { kind: 'message', message: messages[index] }
          : item,
      ),
      hasMore: page.hasMore,
    };
  }

  async queryClientMessagesBySeqs(
    userId: number,
    threadId: number,
    seqs: number[],
  ) {
    const rows = await this.database.db.transaction(
      async (tx) => {
        const { lower, upper } = await this.clientMessageScope(
          tx,
          userId,
          threadId,
        );
        return tx.query.message.findMany({
          where: and(
            eq(message.threadId, threadId),
            inArray(message.seq, seqs),
            gt(message.seq, lower),
            lt(message.seq, upper),
            eq(message.isDeleted, false),
          ),
          orderBy: asc(message.seq),
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return { messages: await this.attachMediaStatus(rows) };
  }

  /** Builds one client history page from one PostgreSQL snapshot. Message presentation enrichment
   * happens after the snapshot, but cannot change the selected message coordinates or gap facts. */
  async queryClientMessagePage(userId: number, query: ClientMessagePageQuery) {
    const page = await this.database.db.transaction(
      async (tx) => {
        const { scope, lower, upper } = await this.clientMessageScope(
          tx,
          userId,
          query.threadId,
        );
        const cursorData = { resumeAfter: lower, resumeBefore: upper };
        const { after } = query;
        let { before } = query;
        const { through } = query;
        let resolvedAnchorSeq: number | null = null;
        const hasAnchor =
          query.anchorSeq !== undefined || query.anchorOriginSeq !== undefined;
        if (hasAnchor) {
          const target = await tx.query.message.findFirst({
            where: and(
              eq(message.threadId, query.threadId),
              gt(message.seq, lower),
              lt(message.seq, upper),
              query.anchorSeq !== undefined
                ? eq(message.seq, query.anchorSeq)
                : query.anchorNamespaceId === 0
                  ? eq(message.seq, query.anchorOriginSeq!)
                  : and(
                      eq(
                        message.publisherNamespaceId,
                        query.anchorNamespaceId!,
                      ),
                      eq(message.originSeq, query.anchorOriginSeq!),
                    ),
            ),
            columns: { seq: true },
          });
          resolvedAnchorSeq = target?.seq ?? null;
          if (!target) {
            return {
              messages: [] as Message[],
              gaps: [] as ClientMessageHistoryGap[],
              scannedThrough: lower,
              hasMore: false,
              resolvedAnchorSeq,
              scanLeft: lower,
              scanRight: lower,
            };
          }
          // The anchor page reads backward including the resolved local slot. Further
          // history reads use only local cursors and never the supplied origin sequence.
          before = target.seq + 1;
        }
        if (after === undefined && before === undefined)
          throw new BusinessException(
            BusinessCode.CLIENT_FEED_CURSOR_UNAVAILABLE,
            'after or before is required; initialize the message query cursor',
            HttpStatus.OK,
            cursorData,
          );
        if (
          (after !== undefined && (after < lower || after >= upper)) ||
          (before !== undefined && (before <= lower + 1 || before > upper))
        )
          throw new BusinessException(
            BusinessCode.CLIENT_FEED_CURSOR_UNAVAILABLE,
            'message query cursor is outside the available coordinate space',
            HttpStatus.OK,
            cursorData,
          );

        const forward = after !== undefined;
        const queryEnd = forward
          ? Math.min(through ?? upper - 1, upper - 1)
          : 0;
        const queryStart = forward
          ? 0
          : Math.max(through ?? lower + 1, lower + 1);

        const rows = await this.queryMessageRows(
          tx,
          query.threadId,
          {
            skip: 1,
            take: query.take + 1,
            orderBy: { seq: forward ? 'asc' : 'desc' },
            cursor: {
              threadId_seq: {
                threadId: query.threadId,
                seq: forward ? after : before!,
              },
            },
            truncateSeq: forward ? queryEnd + 1 : queryStart - 1,
          },
          {
            clearedThroughSeq: scope.clearedSeq,
            visibleThroughSeq: scope.visibleThroughSeq,
          },
        );
        const hasMore = rows.length > query.take;
        const messages = hasMore ? rows.slice(0, query.take) : rows;
        const scannedThrough = hasMore
          ? messages.at(-1)!.seq
          : forward
            ? queryEnd
            : queryStart;
        const scanStart = forward ? after! + 1 : scannedThrough;
        const scanEnd = forward ? scannedThrough : before! - 1;
        const gaps =
          scanStart > scanEnd
            ? []
            : await this.queryClientHistoryGaps(
                tx,
                query.threadId,
                scanStart,
                scanEnd,
                lower + 1,
                upper - 1,
              );

        for (const selected of messages) {
          if (
            gaps.some(
              (gap) =>
                selected.seq >= gap.startSeq && selected.seq <= gap.endSeq,
            )
          )
            throw new Error(
              `message ${query.threadId}:${selected.seq} overlaps a history gap`,
            );
        }
        return {
          messages,
          gaps,
          scannedThrough,
          hasMore,
          resolvedAnchorSeq,
          scanLeft: scanStart - 1,
          scanRight: scanEnd,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    const live = await this.attachMediaStatus(
      page.messages.filter((row) => !row.isDeleted),
    );
    // Deleted slots still participate in scan coordinates, but deletion facts
    // travel only through the independent tombstone feed, never as message rows.
    const messages = live;
    return {
      items: projectMessageHistoryItems(
        { left: page.scanLeft, right: page.scanRight },
        messages,
        page.gaps.map((gap) => ({
          left: gap.startSeq - 1,
          right: gap.endSeq,
          recoverable: gap.recoverable,
        })),
      ),
      scannedThrough: page.scannedThrough,
      hasMore: page.hasMore,
      resolvedAnchorSeq: page.resolvedAnchorSeq,
    };
  }

  private async queryMessageRows(
    db: Database | DatabaseTransaction,
    threadId: number,
    params: MessageQueryParams,
    filters?: {
      clearedThroughSeq?: number | null;
      visibleThroughSeq?: number | null;
    },
  ) {
    // The viewer's per-thread filters, layered on top of the membership-resolved threadId. The
    // thread-wide clearedThroughSeq is validated before this query and is retained only for quote
    // preview filtering; it is deliberately not repeated as a SQL row predicate here.
    const conditions: SQL[] = [eq(message.threadId, threadId)];
    if (
      filters?.visibleThroughSeq !== null &&
      filters?.visibleThroughSeq !== undefined
    )
      conditions.push(lte(message.seq, filters.visibleThroughSeq));
    const cursorSeq = params.cursor?.threadId_seq.seq;
    if (cursorSeq !== undefined) {
      conditions.push(
        params.orderBy?.seq === 'asc'
          ? params.skip === 0
            ? gte(message.seq, cursorSeq)
            : gt(message.seq, cursorSeq)
          : params.skip === 0
            ? lte(message.seq, cursorSeq)
            : lt(message.seq, cursorSeq),
      );
    }
    if (params.truncateSeq !== undefined) {
      conditions.push(
        params.orderBy?.seq === 'asc'
          ? lt(message.seq, params.truncateSeq)
          : gt(message.seq, params.truncateSeq),
      );
    }
    // id is fetched here (not omitted) so attachMediaStatus can resolve MediaMessage authz by messageId;
    // attachMediaStatus strips id before returning (id is the internal global throughput side-channel
    // and must never reach a client).
    return db.query.message.findMany({
      where: and(...conditions),
      orderBy:
        params.orderBy?.seq === 'asc'
          ? asc(message.seq)
          : sql`${message.seq} DESC`,
      limit: params.take,
      offset: cursorSeq === undefined ? params.skip : 0,
    });
  }

  private async queryClientHistoryGaps(
    tx: DatabaseTransaction,
    threadId: number,
    scanStart: number,
    scanEnd: number,
    visibleStart: number,
    visibleEnd: number,
  ): Promise<ClientMessageHistoryGap[]> {
    const rows = await tx
      .select({
        leftExclusive: federationThreadHistoryRange.leftExclusive,
        rightInclusive: federationThreadHistoryRange.rightInclusive,
        messageSeqOffset: federationThreadHistoryRange.messageSeqOffset,
        state: federationThreadHistoryRange.state,
      })
      .from(federationThreadHistoryRange)
      .where(eq(federationThreadHistoryRange.threadId, threadId));
    const gaps = rows
      .filter((row) => row.state !== 'COVERED')
      .map((row) => ({
        startSeq: Math.max(
          row.leftExclusive + 1 + row.messageSeqOffset,
          visibleStart,
          scanStart,
        ),
        endSeq: Math.min(
          row.rightInclusive + row.messageSeqOffset,
          visibleEnd,
          scanEnd,
        ),
        recoverable: row.state === 'PENDING',
      }))
      .filter(
        (gap) =>
          gap.startSeq <= gap.endSeq &&
          gap.startSeq <= scanEnd &&
          gap.endSeq >= scanStart,
      )
      .sort((a, b) => a.startSeq - b.startSeq || a.endSeq - b.endSeq);
    for (let index = 1; index < gaps.length; index++) {
      if (gaps[index]!.startSeq <= gaps[index - 1]!.endSeq)
        throw new Error(`thread ${threadId} has overlapping history gaps`);
    }
    return gaps;
  }

  private deriveReplyText(
    author: string,
    contentType: ContentType,
    content: string,
  ): Pick<ReplyPreview, 'author' | 'body' | 'contentType'> {
    const body = truncateText(derivePreview(contentType, content), 100);
    return {
      author,
      body,
      contentType,
    };
  }

  private async resolveReplyVisual(
    contentType: ContentType,
    rawContent: string,
  ): Promise<
    Pick<
      ReplyPreview,
      'image' | 'imageLabel' | 'imageIdentity' | 'imageSize' | 'imageShape'
    >
  > {
    try {
      const content = JSON.parse(rawContent) as Record<string, unknown>;
      if (
        contentType === ContentType.IMAGE &&
        typeof content['url'] === 'string'
      )
        return {
          image: content['url'],
          imageSize:
            typeof content['size'] === 'number' ? content['size'] : undefined,
          imageShape: 'thumbnail',
        };
      if (contentType === ContentType.LINK) {
        const link = JSON.parse(rawContent) as Record<string, unknown>;
        return typeof link['image'] === 'string'
          ? { image: link['image'], imageShape: 'thumbnail' }
          : {};
      }
      if (contentType === ContentType.CONTACT_CARD) {
        const card = JSON.parse(rawContent) as Record<string, unknown>;
        return {
          ...(typeof card['avatar'] === 'string'
            ? { image: card['avatar'] }
            : {}),
          ...(typeof card['displayName'] === 'string'
            ? { imageLabel: card['displayName'] }
            : {}),
          ...(typeof card['account'] === 'string'
            ? { imageIdentity: card['account'] }
            : {}),
          imageShape: 'avatar',
        };
      }
      if (contentType === ContentType.GALLERY) {
        // Reply thumbnail = the first item that carries a CAS url (digest-sorted order).
        const items = Array.isArray(content['items'])
          ? (content['items'] as Array<Record<string, unknown>>)
          : [];
        const firstUrl = items
          .map((it) => it['url'])
          .find((u): u is string => typeof u === 'string');
        return firstUrl !== undefined
          ? { image: firstUrl, imageShape: 'thumbnail' }
          : {};
      }
    } catch (error) {
      throw new Error('Stored message content is malformed', { cause: error });
    }
    return {};
  }

  /** Batch-enrich stored `{text, quote:{seq}}` envelopes without persisting a preview. Cross-thread
   * callers may provide viewer visibility independently for each source thread. */
  async attachQuotePreviews<T extends Message>(
    msgs: T[],
    filters?:
      | {
          clearedThroughSeq?: number | null;
          visibleThroughSeq?: number | null;
          hideCreators?: MessageAuthorAddress[];
        }
      | Map<
          number,
          {
            clearedThroughSeq?: number | null;
            visibleThroughSeq?: number | null;
            hideCreators?: MessageAuthorAddress[];
          }
        >,
  ): Promise<T[]> {
    if (
      msgs.some((m) => {
        const quote = parseMessageContentQuote(m.content);
        return (
          quote &&
          (m.publisherNamespaceId > 0 ||
            quote.namespaceId !== undefined ||
            quote.originSeq !== undefined ||
            quote.sourceSeq !== undefined)
        );
      })
    ) {
      msgs = await this.database.db.transaction(
        (tx) => resolveStoredQuotes(tx, msgs),
        {
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        },
      );
    }
    const refs = new Map<number, Set<number>>();
    for (const message of msgs) {
      const quote = parseMessageContentQuote(message.content);
      if (quote?.seq === undefined) continue;
      const seqs = refs.get(message.threadId) ?? new Set<number>();
      seqs.add(quote.seq);
      refs.set(message.threadId, seqs);
    }
    if (refs.size === 0) return msgs;

    const targetConditions: SQL[] = [
      or(
        ...[...refs].map(([threadId, seqs]) =>
          and(eq(message.threadId, threadId), inArray(message.seq, [...seqs])),
        ),
      )!,
      eq(message.isDeleted, false),
    ];
    const targets = await this.database.db.query.message.findMany({
      where: and(...targetConditions),
    });
    const authorAddresses = targets.flatMap((target) =>
      target.creatorAccount === null
        ? []
        : [
            {
              account: target.creatorAccount,
              publisherNamespaceId: target.publisherNamespaceId,
              profileNamespaceId: target.profileNamespaceId,
              profileRev: target.profileRev,
            },
          ],
    );
    const authors =
      authorAddresses.length === 0
        ? []
        : await this.database.db.query.profileTable.findMany({
            where: or(
              ...authorAddresses.map((author) =>
                and(
                  eq(profileTable.account, author.account),
                  eq(
                    profileTable.publisherNamespaceId,
                    author.publisherNamespaceId,
                  ),
                  eq(
                    profileTable.profileNamespaceId,
                    author.profileNamespaceId,
                  ),
                  eq(profileTable.profileRev, author.profileRev),
                ),
              ),
            ),
            columns: {
              account: true,
              publisherNamespaceId: true,
              profileNamespaceId: true,
              displayName: true,
              profileRev: true,
            },
          });
    const authorNames = new Map(
      authors.map((author) => [
        JSON.stringify([
          author.account,
          author.publisherNamespaceId,
          author.profileNamespaceId,
          author.profileRev,
        ]),
        author.displayName,
      ]),
    );
    const visibleTargets = targets.filter((target) => {
      const viewerFilters =
        filters instanceof Map ? filters.get(target.threadId) : filters;
      return !(
        (viewerFilters?.clearedThroughSeq !== null &&
          viewerFilters?.clearedThroughSeq !== undefined &&
          target.seq <= viewerFilters.clearedThroughSeq) ||
        (viewerFilters?.visibleThroughSeq !== null &&
          viewerFilters?.visibleThroughSeq !== undefined &&
          target.seq > viewerFilters.visibleThroughSeq) ||
        (target.creatorAccount !== null &&
          viewerFilters?.hideCreators?.some(
            (creator) =>
              creator.account === target.creatorAccount &&
              creator.namespaceId === target.profileNamespaceId,
          ))
      );
    });
    const previews = await Promise.all(
      visibleTargets.map(async (target): Promise<[string, ReplyPreview]> => {
        const text = this.deriveReplyText(
          target.creatorAccount === null
            ? 'System'
            : (authorNames.get(
                JSON.stringify([
                  target.creatorAccount,
                  target.publisherNamespaceId,
                  target.profileNamespaceId,
                  target.profileRev,
                ]),
              ) ?? target.creatorAccount),
          target.contentType,
          target.content,
        );
        const visual =
          target.localState === 'STUB'
            ? {}
            : await this.resolveReplyVisual(target.contentType, target.content);
        return [
          `${target.threadId}:${target.seq}`,
          {
            ...text,
            ...visual,
          },
        ];
      }),
    );
    const byKey = new Map(previews);
    return msgs.map((message) => {
      const quote = parseMessageContentQuote(message.content);
      if (quote?.seq === undefined) return message;
      const preview = byKey.get(`${message.threadId}:${quote.seq}`);
      const viewerFilters =
        filters instanceof Map ? filters.get(message.threadId) : filters;
      const outsideVisibility =
        (viewerFilters?.clearedThroughSeq != null &&
          quote.seq <= viewerFilters.clearedThroughSeq) ||
        (viewerFilters?.visibleThroughSeq != null &&
          quote.seq > viewerFilters.visibleThroughSeq);
      const {
        digest: _digest,
        namespaceId: _namespaceId,
        ...publicQuote
      } = quote;
      return {
        ...message,
        content: JSON.stringify({
          ...JSON.parse(message.content),
          quote: {
            ...publicQuote,
            ...(!preview && quote.seq > 0
              ? { status: 'NOT_FOUND' as const }
              : {}),
            ...(outsideVisibility
              ? { status: 'NOT_FOUND' as const }
              : quote.status
                ? { status: quote.status }
                : {}),
            ...(preview ?? {}),
          },
        }),
      };
    });
  }

  /** Attach the current four-state media availability to each message by
   *  checking, in bulk, whether every CAS digest in its content has a MediaMessage authz row for THIS
   *  message AND a READY MediaAsset. Non-media messages (no digest)
   *  are trivially 'ready'. Two batch queries serve a whole page — no per-row N+1. Strips the internal
   *  id (it never reaches a client). Drives the query-messages response and the media-status probe. */
  async attachMediaStatus<T extends Message>(
    msgs: T[],
  ): Promise<(PublicMessage<T> & { mediaStatus: MediaStatus })[]> {
    if (msgs.length === 0) return [];
    const byMsg = new Map<bigint, string[]>();
    const allDigests = new Set<string>();
    for (const m of msgs) {
      // Reply previews on PURE_TEXT messages may contain a target thumbnail URL. That target owns
      // the MediaMessage authorization row; it must not make the text reply itself look like a
      // failed media upload.
      const ds =
        m.contentType === ContentType.PURE_TEXT
          ? []
          : extractDigests(m.content);
      byMsg.set(m.id, ds);
      for (const d of ds) allDigests.add(d);
    }
    const ids = msgs.map((m) => m.id);
    const [authRows, assetRows, failedTasks] = await Promise.all([
      this.database.db.query.messageAsset.findMany({
        where: inArray(messageAsset.messageId, ids),
        columns: { messageId: true, digest: true },
      }),
      allDigests.size === 0
        ? Promise.resolve(
            [] as {
              digest: string;
              isDeleted: boolean;
              meta: StoredMediaMetadata | null;
              bytes: bigint;
            }[],
          )
        : this.database.db.query.mediaAsset.findMany({
            where: inArray(mediaAsset.digest, [...allDigests]),
            columns: { digest: true, isDeleted: true, meta: true, bytes: true },
          }),
      this.database.db.query.fileSyncProgress.findMany({
        where: and(
          inArray(fileSyncProgress.messageId, ids),
          eq(fileSyncProgress.status, 'FAILED'),
        ),
        columns: { messageId: true },
      }),
    ]);
    // A digest is ready for message m iff an authz row (messageId, digest) exists AND the asset is a
    // live (non-deleted) blob. messageId is BigInt; String(1n) === "1" so the key is collision-free.
    const auth = new Set(authRows.map((r) => `${r.messageId}:${r.digest}`));
    const present = new Set(
      assetRows.filter((a) => !a.isDeleted).map((a) => a.digest),
    );
    const metadata = new Map(
      assetRows.filter((a) => !a.isDeleted).map((a) => [a.digest, a]),
    );
    const failedMessages = new Set(failedTasks.map((task) => task.messageId));
    return msgs.map((m) => {
      if (m.localState !== 'READY') {
        // STUB remains pending until message materialization commits. Task outcomes,
        // not the existence or status of temporary coordination, establish failure.
        return {
          ...stripMessageId(m),
          mediaStatus:
            m.localState === 'FAILED' || failedMessages.has(m.id)
              ? MEDIA_STATUS.FAILED
              : MEDIA_STATUS.PENDING,
        };
      }
      const ds = byMsg.get(m.id) ?? [];
      const ready =
        ds.length === 0 ||
        ds.every((d) => auth.has(`${m.id}:${d}`) && present.has(d));
      return {
        ...stripMessageId(m),
        ...(ready &&
        ['IMAGE', 'VIDEO', 'AUDIO', 'FILE', 'GALLERY'].includes(m.contentType)
          ? { content: hydrateAttachmentMetadata(m.content, metadata) }
          : {}),
        mediaStatus: ready ? MEDIA_STATUS.READY : MEDIA_STATUS.FAILED,
      };
    });
  }

  /** Bulk media-status snapshot for mounted messages in one thread. Returns {seq, status} per
   *  requested seq that exists; missing seqs
   *  are omitted (the client keeps its last known state). Reuses attachMediaStatus for the digest check;
   *  never exposes content/id. */
  async hasMessageMediaDigest(
    threadId: number,
    seq: number,
    digest: string,
  ): Promise<boolean> {
    const materialized = await this.database.db
      .select({ id: messageAsset.messageId })
      .from(messageAsset)
      .innerJoin(message, eq(message.id, messageAsset.messageId))
      .where(
        and(
          eq(message.threadId, threadId),
          eq(message.seq, seq),
          eq(message.isDeleted, false),
          eq(messageAsset.digest, digest),
        ),
      )
      .limit(1);
    if (materialized.length > 0) return true;

    const task = await this.database.db
      .select({ id: fileSyncProgress.id })
      .from(fileSyncProgress)
      .innerJoin(message, eq(message.id, fileSyncProgress.messageId))
      .where(
        and(
          eq(message.threadId, threadId),
          eq(message.seq, seq),
          eq(message.isDeleted, false),
          eq(fileSyncProgress.digest, digest),
        ),
      )
      .limit(1);
    return task.length > 0;
  }

  async queryMediaStatus(
    threadId: number,
    seqs: number[],
  ): Promise<Array<{ seq: number; status: MediaStatus }>> {
    if (seqs.length === 0) return [];
    const msgs = await this.database.db.query.message.findMany({
      where: and(
        eq(message.threadId, threadId),
        inArray(message.seq, seqs),
        eq(message.isDeleted, false),
      ),
    });
    const attached = await this.attachMediaStatus(msgs);
    return attached.map((m) => ({
      seq: m.seq,
      status: m.mediaStatus,
    }));
  }

  /**
   * Substring search over a conversation's text and uploaded-media filenames. Returns lightweight
   * {seq, createdAt} matches (no full bodies) — the client jumps the kernel to each seq and the server
   * renders the bubble via the normal query-messages path on demand. Keyset-paginated by message seq
   * (descending): the client's lastSeq cursor asks for the next older page. Only the text envelope and
   * uploaded-media `name` field and visible quoted-source text are searched; author names are excluded.
   */
  async searchMessages(
    threadId: number,
    keyword: string,
    take: number,
    lastSeq?: number,
    clearedSeq?: number | null,
  ) {
    const cursor =
      lastSeq === undefined ? sql.empty() : sql`AND seq < ${lastSeq}`;
    // Count and page share one statement snapshot. Count excludes cleared messages but not the cursor,
    // so every page reports the total visible matches even if that page is empty.
    const rows = await this.queryRaw<
      Array<{
        seq: number | null;
        createdAt: string | null;
        totalCount: string;
      }>
    >`
      WITH matches AS NOT MATERIALIZED (
        SELECT m.seq, m."createdAt"
        FROM "Message" m
        WHERE m."threadId" = ${threadId}
          AND m."isDeleted" = false
          AND m."localState" = 'READY'
          ${clearedSeq == null ? sql.empty() : sql`AND m.seq > ${clearedSeq}`}
          AND (
            (
              m."contentType" = 'PURE_TEXT'
              AND (m.content::jsonb ->> 'text') ILIKE ${`%${keyword}%`}
            )
            OR (
              m."contentType" = 'PURE_TEXT'
              AND EXISTS (
                SELECT 1 FROM "Message" source
                WHERE source."threadId" = m."threadId"
                  AND source."isDeleted" = false AND source."localState" = 'READY'
                  AND source."contentType" = 'PURE_TEXT'
                  ${clearedSeq == null ? sql.empty() : sql`AND source.seq > ${clearedSeq}`}
                  AND (source.content::jsonb ->> 'text') ILIKE ${`%${keyword}%`}
                  AND (
                    (COALESCE((m.content::jsonb -> 'quote' ->> 'namespaceId')::integer,
                        CASE WHEN m.content::jsonb -> 'quote' ? 'sourceSeq'
                          THEN m."publisherNamespaceId" ELSE 0 END) = 0
                      AND source.seq = COALESCE((m.content::jsonb -> 'quote' ->> 'originSeq')::integer,
                        (m.content::jsonb -> 'quote' ->> 'sourceSeq')::integer,
                        (m.content::jsonb -> 'quote' ->> 'seq')::integer))
                    OR (
                      COALESCE((m.content::jsonb -> 'quote' ->> 'namespaceId')::integer,
                        CASE WHEN m.content::jsonb -> 'quote' ? 'sourceSeq'
                          THEN m."publisherNamespaceId" ELSE 0 END) > 0
                      AND (
                        (source."publisherNamespaceId" = COALESCE((m.content::jsonb -> 'quote' ->> 'namespaceId')::integer, m."publisherNamespaceId")
                          AND source."originSeq" = COALESCE((m.content::jsonb -> 'quote' ->> 'sourceSeq')::integer,
                            (m.content::jsonb -> 'quote' ->> 'seq')::integer))
                      )
                    )
                  )
              )
            )
            OR (
              m."contentType" IN ('IMAGE', 'FILE', 'VIDEO', 'AUDIO')
              AND (m.content::jsonb ->> 'name') ILIKE ${`%${keyword}%`}
            )
            OR (
              m."contentType" = 'GALLERY'
              AND EXISTS (
                SELECT 1
                FROM jsonb_array_elements(m.content::jsonb -> 'items') AS item
                WHERE (item ->> 'name') ILIKE ${`%${keyword}%`}
              )
            )
          )
      )
      SELECT page.seq, page."createdAt", count.total_count AS "totalCount"
      FROM (SELECT COUNT(*) AS total_count FROM matches) count
      LEFT JOIN LATERAL (
        SELECT seq, "createdAt" FROM matches
        WHERE true ${cursor}
        ORDER BY seq DESC
        LIMIT ${take + 1}
      ) page ON true
      ORDER BY page.seq DESC
    `;
    return {
      totalCount: Number(rows[0].totalCount),
      rows: rows.flatMap((row) =>
        row.seq === null || row.createdAt === null
          ? []
          : [
              {
                seq: row.seq,
                createdAt: rawDate(row.createdAt, 'Message.createdAt'),
              },
            ],
      ),
    };
  }

  /** Single message lookup by per-thread (threadId, seq) identity — seq is unique only within a thread,
   *  so both parts of the compound unique are required. Tombstones remain valid read cursors: deletion
   *  removes a body from the visible log, not its position in the thread's monotonic seq space. */
  findMessageBySeq(threadId: number, seq: number) {
    return this.database.db.query.message
      .findFirst({
        where: and(eq(message.threadId, threadId), eq(message.seq, seq)),
      })
      .then((row) => (row ? stripMessageId(row) : null));
  }

  /** Single thread lookup (used by mark-read to resolve "mark all current messages read"). */
  findThread(id: number) {
    return this.database.db.query.messageThread.findFirst({
      where: eq(messageThread.id, id),
    });
  }
}

function truncateText(value: string, max: number): string {
  return [
    ...new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(value),
  ]
    .slice(0, max)
    .map((part) => part.segment)
    .join('');
}
