import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import type { ThreadFeedQueryDto } from '../dto/message.dto.js';
import { ThreadPreviewService } from './thread-preview.service.js';
import { toDisplayText } from '../common/message-entity.js';
import {
  deriveMessagePreviewPresentation,
  type MessagePreviewPresentation,
} from '../../shared/message-preview.js';
import {
  assertThreadAuthor,
  type ThreadAuthor,
} from '../../shared/thread-author.js';

interface ThreadFeedPreview {
  seq: number;
  createdAt: string;
  sender: {
    account: string;
    profileNamespaceId: number;
    profileRev: number;
  };
  status: 'LIVE' | 'USER_RETRACTION' | 'MODERATION_REMOVAL';
  presentation?: MessagePreviewPresentation;
}

export interface ThreadFeedState {
  type: 'P2P' | 'GROUP';
  publisherNamespaceId: number;
  selfMentionNamespaceId: number | null;
  conversationState: 'ACTIVE' | 'READ_ONLY';
  blocked: boolean;
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | null;
  profileAccount: string;
  alias: string | null;
  threadId: number;
  threadFeedId: number;
  threadOrderId: number;
  muted: boolean;
  pinned: boolean;
  pinnedAt: number | null;
  messageEndSeq: number;
  /** Required for a nonzero messageEndSeq; omitted only for an empty thread. */
  author?: ThreadAuthor;
  joinRequestEndFeedId: number;
  joinRequestReadFeedId: number;
  groupInviteEndFeedId: number;
  profileRev: number;
  lastReadSeq: number;
  announcementReadFeedId: number;
  unreadCount: number;
  previews?: ThreadFeedPreview[];
  notificationPreviews?: ThreadFeedPreview[];
}

/** Unified compacted thread snapshots. */
@Injectable()
export class ThreadFeedService {
  @Inject(ThreadPreviewService)
  private readonly previews!: ThreadPreviewService;
  constructor(private readonly database: DatabaseService) {}

  async readEndId(accountId: number): Promise<number> {
    const result = await this.database.db.execute<{ head: number }>(sql`
      SELECT "threadFeedEndId" AS head FROM "Account" WHERE id = ${accountId}`);
    if (!result.rows[0]) throw new Error('Thread feed account not found');
    return result.rows[0].head;
  }

  async queryThreadFeedDelta(accountId: number, request: ThreadFeedQueryDto) {
    const previewCount = request.previewCount ?? 0;
    if (
      !Number.isSafeInteger(previewCount) ||
      previewCount < 0 ||
      (previewCount > 0 && previewCount > this.previews.limit)
    )
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'previewCount exceeds the configured preview limit',
      );
    return this.database.db.transaction(
      async (tx) => {
        const result = await tx.execute<{ threadFeedEndId: number }>(sql`
        SELECT "threadFeedEndId" FROM "Account" WHERE id = ${accountId}`);
        const head = result.rows[0]?.threadFeedEndId;
        if (head === undefined)
          throw new BusinessException(
            BusinessCode.NOT_FOUND,
            'account not found',
          );
        const through = request.through ?? head;
        if (request.after > through || through > head) {
          throw new BusinessException(
            BusinessCode.THREAD_FEED_CURSOR_INVALID,
            'invalid attention feed range',
          );
        }
        const take = request.take ?? 100;
        const resultRows = await tx.execute<
          Omit<ThreadFeedState, 'author'> & {
            authorAccount: string | null;
            authorNamespaceId: number | null;
          }
        >(sql`
        SELECT s."threadId", s."threadFeedId", s."threadOrderId",
               s.muted, s.pinned,
               (extract(epoch FROM s."pinnedAt") * 1000)::double precision AS "pinnedAt",
               s.alias, s."messageEndSeq",
               head."creatorAccount" AS "authorAccount",
               head."profileNamespaceId" AS "authorNamespaceId",
               s."joinRequestEndFeedId",
               s."joinRequestReadFeedId", s."groupInviteEndFeedId",
               s."threadProfileRev" AS "profileRev", s."lastReadSeq", s."announcementReadFeedId",
               s."unreadCount", t.type, t."authorityNamespaceId" AS "publisherNamespaceId",
               CASE WHEN t.type <> 'GROUP' THEN NULL
                 WHEN t."authorityNamespaceId" = 0 THEN 0
                 ELSE origin."peerAssignedLocalNamespaceId" END AS "selfMentionNamespaceId",
               CASE WHEN pair.active THEN 'ACTIVE' ELSE 'READ_ONLY' END AS "conversationState",
               s.blocked, CASE WHEN pair.active THEN s.role ELSE NULL END AS role,
               CASE WHEN t.type = 'GROUP' THEN t."groupAccount"
                 WHEN pair."endpointAAccount" = self.account
                   THEN pair."endpointBAccount" ELSE pair."endpointAAccount" END AS "profileAccount"
        FROM "AccountThreadState" s
        JOIN "Account" self ON self.id = s."accountId"
        JOIN "MessageThread" t ON t.id = s."threadId"
        LEFT JOIN "Message" head ON head."threadId" = s."threadId"
          AND head.seq = s."messageEndSeq"
          AND head.seq <= COALESCE(s."messageVisibleThroughSeq", s."messageEndSeq")
        LEFT JOIN "IdentityNamespace" origin ON origin.id = t."authorityNamespaceId"
        JOIN "RelationshipPair" pair ON pair."threadId" = t.id AND pair.established
          AND ((pair."endpointAType" = 'USER' AND pair."endpointAAccount" = self.account
            AND pair."endpointANamespaceId" = 0)
            OR (pair."endpointBType" = 'USER' AND pair."endpointBAccount" = self.account
              AND pair."endpointBNamespaceId" = 0))
        WHERE s."accountId" = ${accountId}
          AND s."threadFeedId" > ${request.after} AND s."threadFeedId" <= ${through}
        ORDER BY s."threadFeedId" LIMIT ${take + 1}`);
        const hasMore = resultRows.rows.length > take;
        const items: ThreadFeedState[] = resultRows.rows
          .slice(0, take)
          .map(({ authorAccount, authorNamespaceId, ...item }) => {
            // The feed head is already account-scoped. Author identity survives
            // body deletion and history clearing; it is not a readable body or
            // an unread preview. Never replace a missing head with an older row.
            const author =
              item.messageEndSeq === 0
                ? undefined
                : { account: authorAccount, namespaceId: authorNamespaceId };
            assertThreadAuthor(item.messageEndSeq, author);
            return author === undefined ? item : { ...item, author };
          });
        if (previewCount > 0) {
          for (const item of items) {
            const rows = await this.previews.readInTx(
              tx,
              accountId,
              item.threadId,
              previewCount,
            );
            item.previews = [];
            item.notificationPreviews = [];
            for (const preview of rows) {
              const entry: ThreadFeedPreview = {
                seq: preview.seq,
                createdAt: new Date(preview.createdAt).toISOString(),
                sender: {
                  account: preview.creatorAccount,
                  profileNamespaceId: preview.profileNamespaceId,
                  profileRev: preview.profileRev,
                },
                status: preview.isDeleted ? preview.deletionType! : 'LIVE',
                ...(!preview.isDeleted
                  ? {
                      presentation: deriveMessagePreviewPresentation(
                        preview.contentType!,
                        preview.content!,
                        toDisplayText,
                      ),
                    }
                  : {}),
              };
              if (preview.inList) item.previews.push(entry);
              if (preview.inNotifications)
                item.notificationPreviews.push(entry);
            }
          }
        }
        return {
          threadFeedEndId: head,
          through,
          scannedThrough: hasMore
            ? items[items.length - 1].threadFeedId
            : through,
          hasMore,
          items,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
