import { HttpStatus, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { federationThreadHistoryRange } from '../database/schema.js';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { QuoteOriginEventsService } from '../message/quote-origin-events.service.js';
import { DatabaseService } from '../database/database.service.js';
import { ContentType } from '../database/enums.js';
import { HistoryIntervalEventsService } from '../message/history-interval-events.service.js';
import {
  FORWARD_MAX_WIRE_JSON_BYTES,
  type InboundForwardWireBundle,
} from '../forward/forward-bundle.service.js';
import {
  encodeFederationResourceComponent,
  requireBundleId,
} from './federation-resource-request.js';
import type { FederationReverseThreadSource } from './federation-reverse-thread-source.js';
import { S2sResponseError } from './federation-errors.js';
import { FederationInboundMessageCommitService } from './federation-inbound-message-commit.service.js';
import { FederationInboundMessagePreparationService } from './federation-inbound-message-preparation.service.js';
import { FederationInboundMessageEffectsService } from './federation-inbound-message-effects.service.js';
import {
  FederationThreadResourceClient,
  type FederationThreadResourceResponse,
} from './federation-thread-resource-client.service.js';
import type {
  FederationMessageFeedMessage,
  FederationMessageQueryPage,
} from './federation-message-feed.service.js';
import {
  FederationThreadReverseRoundService,
  type FederationReverseMessageResult,
  type FederationReverseRoundContext,
  type FederationThreadReverseRoundResult,
} from './federation-thread-reverse-round.service.js';
import { FederationThreadSyncStateService } from './federation-thread-sync-state.service.js';
import { FederationThreadSourceService } from './federation-thread-source.service.js';

interface BufferedReverseMessageBatch {
  response: FederationThreadResourceResponse<FederationMessageQueryPage>;
  before: number;
  through?: number;
  prefetchedForwardClosures: ReadonlyMap<number, InboundForwardWireBundle>;
}

/** Connects one caller-owned reverse round to signed peer reads and durable local application.
 * Scheduling and per-direction single-flight ownership deliberately remain outside this service. */
@Injectable()
export class FederationThreadReverseRoundExecutorService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rounds: FederationThreadReverseRoundService,
    private readonly threadResources: FederationThreadResourceClient,
    private readonly inboundMessageCommits: FederationInboundMessageCommitService,
    private readonly messageEffects: FederationInboundMessageEffectsService,
    private readonly sources: FederationThreadSourceService,
    private readonly historyIntervals: HistoryIntervalEventsService,
    private readonly preparation: FederationInboundMessagePreparationService,
    private readonly references: QuoteOriginEventsService,
  ) {}

  async run(
    threadId: number,
    namespaceId: number,
    signal: AbortSignal,
    take?: number,
    dirty = true,
  ): Promise<FederationThreadReverseRoundResult> {
    signal.throwIfAborted();
    const source = await this.sources.resolve(threadId, namespaceId);
    if (source.kind === 'GROUP' && source.localGroupAuthority) {
      throw new Error('member submission streams cannot be pulled in reverse');
    }
    let messageBatch: BufferedReverseMessageBatch | null = null;
    const result = await this.rounds.run(
      threadId,
      namespaceId,
      {
        fetchMessages: async (params) => {
          signal.throwIfAborted();
          const fetched = await this.fetchMessages(source, params, signal);
          messageBatch = fetched.batch;
          return fetched.result;
        },
        complete: ({ context, closesGap }) => {
          signal.throwIfAborted();
          if (!messageBatch)
            throw new Error('reverse round completed without a message batch');
          return this.commit(source, context, closesGap, messageBatch, signal);
        },
        markUnavailable: ({ context }) =>
          this.markUnavailable(source, context, signal),
      },
      signal,
      take,
      dirty,
    );
    // A history boundary also commits terminal UNAVAILABLE evidence, even
    // though it does not commit a message page. Idle rounds scan nothing.
    const first = result.committed ? result.batchOldestSeq : result.throughSeq;
    if (result.fetchedMessages && first !== null) {
      this.references.publishCommitted({
        threadId,
        namespaceId,
        first,
        last: result.beforeSeq - 1,
      });
    }
    return result;
  }

  private async fetchMessages(
    source: FederationReverseThreadSource,
    params: { before: number; through?: number; take: number },
    signal: AbortSignal,
  ): Promise<{
    result: FederationReverseMessageResult;
    batch: BufferedReverseMessageBatch | null;
  }> {
    const query = new URLSearchParams();
    query.set('account', source.demand.account);
    if ('peerAccount' in source.demand)
      query.set('peerAccount', source.demand.peerAccount);
    query.set('before', params.before.toString());
    if (params.through !== undefined)
      query.set('through', params.through.toString());
    query.set('take', params.take.toString());
    query.set(
      'includeSelf',
      source.kind === 'GROUP' && source.localGroupAuthority ? 'false' : 'true',
    );

    let response: FederationThreadResourceResponse<FederationMessageQueryPage>;
    try {
      response = await this.threadResources.fetch<FederationMessageQueryPage>(
        source.threadId,
        `/somfp/v1/messages?${query.toString()}`,
        source.namespaceId,
        signal,
        16 * 1024 * 1024,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof S2sResponseError &&
        error.code === BusinessCode.FEDERATION_FEED_CURSOR_UNAVAILABLE
      ) {
        const bounds = this.parseCursorUnavailable(error.data);
        if (bounds && params.before <= bounds.resumeAfter + 1) {
          // Only a window the peer refuses as a whole is history it will never
          // serve. Positions below its floor inside a returned page are
          // accounted for by that page, like any other scanned coordinate.
          return { result: { kind: 'history-boundary' }, batch: null };
        }
      }
      throw error;
    }

    this.assertMessagePage(source, response.data, params);
    const prefetchedForwardClosures = await this.prefetchForwardClosures(
      source,
      response,
      signal,
    );
    return {
      result: {
        kind: 'page',
        scannedThrough: response.data.scannedThrough,
        hasMore: response.data.hasMore,
      },
      batch: {
        response,
        before: params.before,
        ...(params.through === undefined ? {} : { through: params.through }),
        prefetchedForwardClosures,
      },
    };
  }

  private parseCursorUnavailable(data: unknown): {
    resumeAfter: number;
    resumeBefore: number;
  } | null {
    if (typeof data !== 'object' || data === null || Array.isArray(data))
      return null;
    const value = data as Record<string, unknown>;
    if (
      Object.keys(value).length !== 2 ||
      !Number.isSafeInteger(value['resumeAfter']) ||
      Number(value['resumeAfter']) < 0 ||
      !Number.isSafeInteger(value['resumeBefore']) ||
      Number(value['resumeBefore']) < 1 ||
      Number(value['resumeBefore']) <= Number(value['resumeAfter'])
    )
      return null;
    return {
      resumeAfter: Number(value['resumeAfter']),
      resumeBefore: Number(value['resumeBefore']),
    };
  }

  private assertMessagePage(
    source: FederationReverseThreadSource,
    page: FederationMessageQueryPage,
    params: { before: number; through?: number },
  ): void {
    if (
      !page ||
      !Array.isArray(page.messages) ||
      !Number.isSafeInteger(page.scannedThrough) ||
      page.scannedThrough < 1 ||
      page.scannedThrough >= params.before ||
      (params.through !== undefined && page.scannedThrough < params.through) ||
      typeof page.hasMore !== 'boolean' ||
      (params.through !== undefined &&
        page.hasMore !== page.scannedThrough > params.through)
    ) {
      this.malformed('peer returned an invalid reverse message page boundary');
    }
    let previousSeq = params.before;
    for (const item of page.messages) {
      const expectedThread = source.demand;
      const threadMatches =
        item &&
        typeof item.thread === 'object' &&
        item.thread !== null &&
        item.thread.account === expectedThread.account &&
        ('peerAccount' in expectedThread
          ? 'peerAccount' in item.thread &&
            item.thread.peerAccount === expectedThread.peerAccount
          : !('peerAccount' in item.thread));
      if (
        !item ||
        !threadMatches ||
        !Number.isSafeInteger(item.seq) ||
        item.seq < page.scannedThrough ||
        item.seq >= previousSeq
      ) {
        this.malformed('peer returned messages outside strict reverse order');
      }
      previousSeq = item.seq;
    }
  }

  private async prefetchForwardClosures(
    source: FederationReverseThreadSource,
    messageResponse: FederationThreadResourceResponse<FederationMessageQueryPage>,
    signal: AbortSignal,
  ): Promise<ReadonlyMap<number, InboundForwardWireBundle>> {
    const result = new Map<number, InboundForwardWireBundle>();
    const byBundleId = new Map<string, InboundForwardWireBundle>();
    for (const [index, item] of messageResponse.data.messages.entries()) {
      if (item.contentType !== ContentType.FORWARD) continue;
      let bundleId: string;
      try {
        bundleId = this.parseForwardBundleId(item);
      } catch (error) {
        if (
          error instanceof BusinessException &&
          error.bizCode === BusinessCode.FEDERATION_MALFORMED
        ) {
          // Page application logs and isolates malformed cards in their own savepoints.
          continue;
        }
        throw error;
      }
      let closure = byBundleId.get(bundleId);
      if (!closure) {
        const response =
          await this.threadResources.fetch<InboundForwardWireBundle>(
            source.threadId,
            `/somfp/v1/forward-bundles/${encodeFederationResourceComponent(bundleId)}`,
            source.namespaceId,
            signal,
            FORWARD_MAX_WIRE_JSON_BYTES,
          );
        this.assertSameAuthority(messageResponse, response);
        closure = response.data;
        byBundleId.set(bundleId, closure);
      }
      result.set(index, closure);
    }
    return result;
  }

  private parseForwardBundleId(item: FederationMessageFeedMessage): string {
    try {
      const content = JSON.parse(item.content) as Record<string, unknown>;
      if (
        !content ||
        typeof content !== 'object' ||
        Array.isArray(content) ||
        Object.keys(content).length !== 1 ||
        typeof content['bundleId'] !== 'string'
      )
        throw new Error('invalid FORWARD card');
      return requireBundleId(content['bundleId']);
    } catch {
      this.malformed('peer returned an invalid FORWARD card');
    }
  }

  private assertSameAuthority(
    message: FederationThreadResourceResponse<unknown>,
    dependency: FederationThreadResourceResponse<unknown>,
  ): void {
    if (
      dependency.threadId !== message.threadId ||
      dependency.peerDomain !== message.peerDomain ||
      dependency.peerToken.domain !== message.peerToken.domain ||
      dependency.peerToken.namespaceId !== message.peerToken.namespaceId ||
      dependency.peerToken.rootPublicKey !== message.peerToken.rootPublicKey
    ) {
      throw new BusinessException(
        BusinessCode.FEDERATION_PEER_IDENTITY_LOST,
        `federation thread ${message.threadId} changed while fetching a forward bundle`,
      );
    }
  }

  private async commit(
    source: FederationReverseThreadSource,
    context: FederationReverseRoundContext,
    closesGap: boolean,
    batch: BufferedReverseMessageBatch,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    let publish: (() => Promise<void>) | undefined;
    const messages = await this.preparation.prepare(
      batch.response,
      batch.prefetchedForwardClosures,
      context.authorizationEpoch,
      {
        direction: 'reverse',
        before: batch.before,
        ...(batch.through === undefined ? {} : { through: batch.through }),
      },
      signal,
    );
    signal.throwIfAborted();
    const intervals = await this.database.db.transaction(async (tx) => {
      signal.throwIfAborted();
      await FederationThreadSyncStateService.commitReverseBatchInTx(tx, {
        threadId: source.threadId,
        namespaceId: source.namespaceId,
        authorizationEpoch: context.authorizationEpoch,
        gapId: context.gapId,
        beforeSeq: batch.before,
        scannedThrough: context.nextBeforeSeq,
        throughSeq: context.throughSeq,
        closesGap,
        hasMessages: messages.length > 0,
        writeMessages: async (threadLock, resolveOffset) => {
          await FederationThreadSourceService.assertAudienceInTx(
            threadLock,
            source,
          );
          if (messages.length === 0) return;

          const groups = new Map<
            number,
            {
              messages: Array<(typeof messages)[number]>;
              minSeq: number;
              maxSeq: number;
            }
          >();
          for (const prepared of messages) {
            const messageSeqOffset = await resolveOffset(prepared.item.seq);
            if (messageSeqOffset === null) continue;
            const existing = groups.get(messageSeqOffset);
            if (existing) {
              existing.messages.push(prepared);
              if (prepared.item.seq < existing.minSeq)
                existing.minSeq = prepared.item.seq;
              if (prepared.item.seq > existing.maxSeq)
                existing.maxSeq = prepared.item.seq;
            } else {
              groups.set(messageSeqOffset, {
                messages: [prepared],
                minSeq: prepared.item.seq,
                maxSeq: prepared.item.seq,
              });
            }
          }

          const allEffects: Awaited<
            ReturnType<
              FederationInboundMessageCommitService['commitMessagePageInTx']
            >
          > = [];
          const singleGroup = groups.size === 1;

          for (const [messageSeqOffset, group] of groups.entries()) {
            const processedLeft = singleGroup
              ? context.nextBeforeSeq - 1
              : group.minSeq - 1;
            const processedRight = singleGroup
              ? batch.before - 1
              : group.maxSeq;
            const effects =
              await this.inboundMessageCommits.commitMessagePageInTx(tx, {
                messages: group.messages,
                peerToken: batch.response.peerToken,
                threadLock,
                messageSeqOffset,
                processedInterval: {
                  left: processedLeft,
                  right: processedRight,
                },
              });
            for (const effect of effects) {
              allEffects.push(effect);
            }
          }

          if (allEffects.length > 0) {
            publish = async () => {
              await this.messageEffects.publish(
                batch.response.peerDomain,
                allEffects,
              );
            };
          }
        },
      });
      signal.throwIfAborted();
      const ranges = await tx.select().from(federationThreadHistoryRange).where(and(
        eq(federationThreadHistoryRange.threadId, source.threadId),
        eq(federationThreadHistoryRange.namespaceId, source.namespaceId),
      ));
      return ranges.flatMap((range) => {
        const left = Math.max(range.leftExclusive, context.nextBeforeSeq - 1);
        const right = Math.min(range.rightInclusive, batch.before - 1);
        return left < right ? [{
          left: left + range.messageSeqOffset,
          right: right + range.messageSeqOffset,
        }] : [];
      });
    });
    for (const interval of intervals)
      this.historyIntervals.publishCommitted({ threadId: source.threadId, ...interval });
    await publish?.();
  }

  private async markUnavailable(
    source: FederationReverseThreadSource,
    context: FederationReverseRoundContext,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    const intervals = await this.database.db.transaction(async (tx) => {
      signal.throwIfAborted();
      const marked =
        await FederationThreadSyncStateService.markReverseGapUnavailableInTx(
          tx,
          {
            threadId: source.threadId,
            namespaceId: source.namespaceId,
            authorizationEpoch: context.authorizationEpoch,
            gapId: context.gapId,
            beforeSeq: context.nextBeforeSeq,
            throughSeq: context.throughSeq,
          },
        );
      signal.throwIfAborted();
      return marked;
    });
    for (const interval of intervals)
      this.historyIntervals.publishCommitted({
        threadId: source.threadId,
        ...interval,
      });
  }

  private malformed(message: string): never {
    throw new BusinessException(
      BusinessCode.FEDERATION_MALFORMED,
      message,
      HttpStatus.BAD_REQUEST,
    );
  }
}
