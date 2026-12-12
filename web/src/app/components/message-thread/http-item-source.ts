import { defer, EMPTY, Observable } from 'rxjs';
import {
  CancellationScope,
  awaitAbortable,
} from '../../lib/async/cancellation-scope';
import { MessageRepository } from '../../services/message-repository.service';
import {
  failedMatchingIntentIds,
  ThreadSendOutbox,
} from '../../services/thread-send-outbox.service';
import type { ConversationItem } from '../../services/model';
import type { CbBuildInput } from '../../lib/chat-box/chat-box-scroller';
import type { MessageInput, ServerGap } from '../message-cards/message-input';
import type {
  MessagePageResult,
  CbSource,
  CbSourceWindowRequest,
  GapSource,
} from '../../lib/chat-box/cb-source';

type HistoryQuery =
  | CbSourceWindowRequest
  | { kind: 'older'; before: number; count: number }
  | { kind: 'newer'; after: number; count: number };

interface HistoryResult {
  items: MessageInput[];
  hasOld: boolean;
  hasNew: boolean;
}

export interface HttpItemSourceLiveOpts {
  /** Called only for successfully committed interval scans. */
  onHistoryIntervalStarted?: () => (left: number, right: number) => void;
}

/** One-shot binding source. Repository owns database access; source owns queries.
 * No native history facade, display DTO, shared head mirror or tomb scheduler. */
export class HttpItemSource implements CbSource, GapSource {
  private readonly lifetime: CancellationScope;
  private readonly onLifetimeAbort = (): void => this.destroy();

  constructor(
    private readonly conv: ConversationItem,
    private readonly entryReadSeq: number,
    private readonly repo: MessageRepository,
    private readonly outbox: ThreadSendOutbox,
    private readonly live: HttpItemSourceLiveOpts,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.lifetime = new CancellationScope(signal);
    this.lifetime.signal.addEventListener('abort', this.onLifetimeAbort, { once: true });
    // Conversation latest seq/author notifications belong to the scene, which
    // subscribes before creating this source. No source head mirror or relay.
  }

  async loadWindow(
    request: CbSourceWindowRequest,
    signal: AbortSignal,
  ): Promise<CbBuildInput> {
    const scope = new CancellationScope(this.lifetime.signal, signal);
    try {
      scope.signal.throwIfAborted();
      const result = await this.queryHistory(request, scope.signal);
      const items = await this.suppressDeleted(result.items, scope.signal);
      scope.signal.throwIfAborted();
      await this.confirmSendingTasks(items);
      scope.signal.throwIfAborted();
      const { hasOld, hasNew } = result;
      if (request.kind === 'start') return { older: [], newer: items, hasOld, hasNew };
      if (request.kind === 'latest') return { older: items, newer: [], hasOld, hasNew };
      const split = items.findIndex((item) =>
        ('seq' in item ? item.seq : item.right) >= request.messageId,
      );
      return split < 0
        ? { older: items, newer: [], hasOld, hasNew }
        : { older: items.slice(0, split), newer: items.slice(split), hasOld, hasNew };
    } finally {
      scope.dispose();
    }
  }

  /** Retire only failed leftovers; in-flight sends belong to their own response. */
  private async confirmSendingTasks(items: readonly MessageInput[]): Promise<void> {
    const clientMessageIds = items.flatMap((item) =>
      'seq' in item && item.clientMessageId ? [item.clientMessageId] : [],
    );
    const failed = failedMatchingIntentIds(
      this.outbox.forThread(this.conv.threadId), clientMessageIds,
    );
    if (failed.length) await this.outbox.confirm(this.conv.threadId, failed);
  }

  async getOlder(
    cursorId: number,
    count: number,
    signal: AbortSignal = this.lifetime.signal,
  ): Promise<Extract<MessagePageResult, { kind: 'items' }>> {
    return this.loadPage({ kind: 'older', before: cursorId, count }, signal);
  }

  async getNewer(
    cursorId: number,
    count: number,
    signal: AbortSignal = this.lifetime.signal,
  ): Promise<Extract<MessagePageResult, { kind: 'items' }>> {
    return this.loadPage({ kind: 'newer', after: cursorId, count }, signal);
  }

  private async loadPage(
    query: Extract<HistoryQuery, { kind: 'older' | 'newer' }>,
    signal: AbortSignal,
  ): Promise<Extract<MessagePageResult, { kind: 'items' }>> {
    const scope = new CancellationScope(this.lifetime.signal, signal);
    try {
      scope.signal.throwIfAborted();
      const result = await this.queryHistory(query, scope.signal);
      const items = await this.suppressDeleted(result.items, scope.signal);
      scope.signal.throwIfAborted();
      if (query.kind === 'newer') await this.confirmSendingTasks(items);
      scope.signal.throwIfAborted();
      return {
        kind: 'items', items,
        hasMore: query.kind === 'older' ? result.hasOld : result.hasNew,
      };
    } finally {
      scope.dispose();
    }
  }

  requestOlder(cursorId: number, count: number): Observable<MessagePageResult> {
    return messagePageRequest(this.lifetime.signal, (signal) =>
      this.getOlder(cursorId, count, signal),
    );
  }

  requestNewer(cursorId: number, count: number): Observable<MessagePageResult> {
    return messagePageRequest(this.lifetime.signal, (signal) =>
      this.getNewer(cursorId, count, signal),
    );
  }

  requestMessagesForEmptyWindow(count: number): Observable<MessagePageResult> {
    return this.requestNewer(this.entryReadSeq, count);
  }

  watchInterval(_gap: ServerGap): Observable<MessageInput[]> {
    return defer(() => {
      if (this.lifetime.signal.aborted) return EMPTY;
      // TODO: Own the interval consumer here: subscribe before requesting, query
      // notified coordinates, commit via repo, then publish complete raw replacements.
      // Preserve unscanned gap fragments. Report onHistoryIntervalStarted's callback
      // only after commit. Unsubscribe and binding abort cancel this consumer;
      // do not restore the removed repository pump, timers or global tomb scheduling.
      throw new Error('TODO: implement source-owned interval subscription');
    });
  }

  destroy(): void {
    this.lifetime.signal.removeEventListener('abort', this.onLifetimeAbort);
    this.lifetime.cancel();
  }

  private async suppressDeleted(
    items: readonly MessageInput[],
    signal: AbortSignal,
  ): Promise<MessageInput[]> {
    signal.throwIfAborted();
    const seqs = items.flatMap((item) => 'seq' in item ? [item.seq] : []);
    const deletions = seqs.length
      ? await awaitAbortable(this.repo.getMessageDeletions(this.conv.threadId, seqs), signal)
      : [];
    signal.throwIfAborted();
    const deleted = new Set(deletions.map(({ seq }) => seq));
    return items.filter((item) => {
      if (!('seq' in item)) return true;
      if (item.isDeleted || deleted.has(item.seq)) return false;
      return true;
    });
  }

  // TODO: Add an explicit-seq query capability for forward previews. Coordinate
  // repository reads and a backend batch-by-seq API for unresolved messages;
  // persist returned targets without asserting adjacent interval coverage.
  // Define per-target missing/deleted/error outcomes and cancellable consumers.
  // Forward UI owns summaries and tomb subscriptions, including filtering results
  // delivered after a tomb and removing later-deleted targets from send eligibility.
  // Do not reuse a directional history page or create a display-summary DTO here.
  private async queryHistory(
    _query: HistoryQuery,
    signal: AbortSignal,
  ): Promise<HistoryResult> {
    signal.throwIfAborted();
    // TODO: Coordinate repository message/range reads with message-page transport.
    // Mixed cached/network history is required; do not require an all-gap interval.
    // Validate scan progress, commit through repo, return raw committed messages and
    // server gaps with explicit directional evidence. Empty items never prove an edge.
    // Accept targets directly in loadWindow; no prepare/resolve-existence stage.
    // Bind storage/session lifetime before I/O so stale responses cannot commit.
    throw new Error('TODO: implement source-owned history query');
  }
}

function messagePageRequest(
  parent: AbortSignal,
  work: (signal: AbortSignal) => Promise<MessagePageResult>,
): Observable<MessagePageResult> {
  return new Observable((subscriber) => {
    if (parent.aborted) {
      subscriber.complete();
      return;
    }
    const request = new CancellationScope(parent);
    const abort = () => subscriber.complete();
    request.signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve()
      .then(() => {
        request.signal.throwIfAborted();
        return work(request.signal);
      })
      .catch((error): MessagePageResult => ({ kind: 'error', error }))
      .then((result) => {
        if (subscriber.closed || request.signal.aborted) return;
        subscriber.next(result);
        subscriber.complete();
      });
    return () => {
      request.signal.removeEventListener('abort', abort);
      request.cancel();
    };
  });
}
