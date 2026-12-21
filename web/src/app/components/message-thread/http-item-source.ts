import { SourceTombs, type TombCommit } from './source-tombs';
import type { ActivityRequest, ActivityResult } from './activity-entry';
import { Observable } from 'rxjs';
import { awaitAbortable } from '../../lib/async/cancellation-scope';
import { MessageRepository } from '../../services/message-repository.service';
import {
  failedMatchingIntentIds,
  ThreadSendOutbox,
} from '../../services/thread-send-outbox.service';
import type { MessageInput } from '../message-cards/message-input';
import type {
  MessagePageResult,
  SourceWindowResult,
  CbSource,
  CbSourceWindowRequest,
  GapSource,
  GapPageRequest,
  GapPageResult,
} from '../../lib/chat-box/cb-source';

type HistoryQuery =
  | CbSourceWindowRequest
  | { kind: 'older'; before: number; count: number }
  | { kind: 'newer'; after: number; count: number }
  | { kind: 'activity'; start: number; end: number; count: number }
  | { kind: 'gap-newer'; after: number; through: number; count: number }
  | { kind: 'gap-older'; before: number; through: number; count: number };

interface HistoryResult {
  items: MessageInput[];
  hasOld: boolean;
  hasNew: boolean;
  /** Local (left,right] scan boundary; older wire cursor is converted by queryHistory. */
  gapCoverage?: { scannedThrough: number; hasMore: boolean };
  /** Required for a finite descending Activity scan, independent of visible items. */
  activityCoverage?: { coveredAfter: number; hasMore: boolean };
}

/** One-shot binding source. Repository owns database access; source owns queries.
 * No native history facade, display DTO, shared head mirror or tomb scheduler. */
export class HttpItemSource implements CbSource, GapSource {
  private readonly tombSubscription: SourceTombs;
  readonly tombs: SourceTombs['changes'];
  private readonly cancellation = new AbortController();
  private readonly signal: AbortSignal;
  private readonly onLifetimeAbort = (): void => this.destroy();

  constructor(
    private readonly threadId: number,
    private readonly repo: MessageRepository,
    private readonly outbox: ThreadSendOutbox,
    signal: AbortSignal,
    tombCommits: Observable<TombCommit>,
  ) {
    signal.throwIfAborted();
    this.signal = AbortSignal.any([signal, this.cancellation.signal]);
    this.tombSubscription = new SourceTombs(tombCommits, this.signal, threadId);
    this.tombs = this.tombSubscription.changes;
    this.signal.addEventListener('abort', this.onLifetimeAbort, { once: true });
    // Conversation latest seq/author notifications belong to Chatbox, which
    // subscribes before creating this source. No source head mirror or relay.
  }

  async loadWindow(
    request: CbSourceWindowRequest,
    signal: AbortSignal,
  ): Promise<SourceWindowResult> {
    const workSignal = AbortSignal.any([this.signal, signal]);
    workSignal.throwIfAborted();
    const result = await this.queryHistory(request, workSignal);
    const items = await this.suppressDeleted(result.items, workSignal);
    workSignal.throwIfAborted();
    await this.confirmSendingTasks(items);
    workSignal.throwIfAborted();
    const { hasOld, hasNew } = result;
    if (request.kind === 'start') return { older: [], newer: items, hasOld, hasNew };
    if (request.kind === 'latest') return { older: items, newer: [], hasOld, hasNew };
    const split = items.findIndex((item) =>
      ('seq' in item ? item.seq : item.right) >= request.messageId,
    );
    return split < 0
      ? { older: items, newer: [], hasOld, hasNew }
      : { older: items.slice(0, split), newer: items.slice(split), hasOld, hasNew };
  }

  /** Retire only failed leftovers; in-flight sends belong to their own response. */
  private async confirmSendingTasks(items: readonly MessageInput[]): Promise<void> {
    const clientMessageIds = items.flatMap((item) =>
      'seq' in item && item.clientMessageId ? [item.clientMessageId] : [],
    );
    const failed = failedMatchingIntentIds(
      this.outbox.forThread(this.threadId), clientMessageIds,
    );
    if (failed.length) await this.outbox.confirm(this.threadId, failed);
  }

  private async loadPage(
    query: Extract<HistoryQuery, { kind: 'older' | 'newer' }>,
    signal: AbortSignal,
  ): Promise<Extract<MessagePageResult, { kind: 'items' }>> {
    const workSignal = AbortSignal.any([this.signal, signal]);
    workSignal.throwIfAborted();
    // The older side ends at before. Non-positive ends are outside message
    // history: this proves hasOld=false without a repository or network query.
    if (query.kind === 'older' && query.before <= 0) {
      return { kind: 'items', items: [], hasMore: false };
    }
    const result = await this.queryHistory(query, workSignal);
    const items = await this.suppressDeleted(result.items, workSignal);
    workSignal.throwIfAborted();
    if (query.kind === 'newer') await this.confirmSendingTasks(items);
    workSignal.throwIfAborted();
    return {
      kind: 'items', items,
      hasMore: query.kind === 'older' ? result.hasOld : result.hasNew,
    };
  }

  async requestActivity(request: ActivityRequest, signal: AbortSignal): Promise<ActivityResult> {
    const workSignal = AbortSignal.any([this.signal, signal]);
    workSignal.throwIfAborted();
    const result = await this.queryHistory({ kind: 'activity', start: request.start, end: request.end, count: 20 }, workSignal);
    const coverage = result.activityCoverage;
    if (!coverage || coverage.coveredAfter < request.end || coverage.coveredAfter > request.start)
      throw new Error('Missing or invalid Activity scan coverage');
    const items = await this.suppressDeleted(result.items, workSignal);
    workSignal.throwIfAborted();
    await this.confirmSendingTasks(items);
    workSignal.throwIfAborted();
    return { kind: 'activity-result', request, items, ...coverage };
  }

  requestOlder(cursorId: number, count: number): Observable<MessagePageResult> {
    return messagePageRequest(this.signal, (signal) =>
      this.loadPage({ kind: 'older', before: cursorId, count }, signal),
    );
  }

  requestNewer(cursorId: number, count: number): Observable<MessagePageResult> {
    return messagePageRequest(this.signal, (signal) =>
      this.loadPage({ kind: 'newer', after: cursorId, count }, signal),
    );
  }

  async requestGapPage(request: GapPageRequest, signal: AbortSignal): Promise<GapPageResult> {
    const workSignal = AbortSignal.any([this.signal, signal]);
    workSignal.throwIfAborted();
    if (!Number.isSafeInteger(request.left) || !Number.isSafeInteger(request.right) ||
      request.left < 0 || request.right <= request.left || request.right >= Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(request.count) || request.count <= 0)
      throw new Error('Invalid bounded gap request');
    // Wire cursors are exclusive; the opposite through boundary is inclusive.
    const query: HistoryQuery = request.direction === 'newer'
      ? { kind: 'gap-newer', after: request.left, through: request.right, count: request.count }
      : { kind: 'gap-older', before: request.right + 1, through: request.left + 1, count: request.count };
    const result = await this.queryHistory(query, workSignal);
    const coverage = result.gapCoverage;
    if (!coverage || !Number.isSafeInteger(coverage.scannedThrough) ||
      coverage.scannedThrough < request.left || coverage.scannedThrough > request.right)
      throw new Error('Missing or invalid bounded gap coverage');
    const items = await this.suppressDeleted(result.items, workSignal);
    workSignal.throwIfAborted();
    return { items, ...coverage };
  }

  destroy(): void {
    this.tombSubscription.destroy();
    this.signal.removeEventListener('abort', this.onLifetimeAbort);
    this.cancellation.abort();
  }

  private async suppressDeleted(
    items: readonly MessageInput[],
    signal: AbortSignal,
  ): Promise<MessageInput[]> {
    signal.throwIfAborted();
    const seqs = items.flatMap((item) => 'seq' in item ? [item.seq] : []);
    const deletions = seqs.length
      ? await awaitAbortable(this.repo.getMessageDeletions(this.threadId, seqs), signal)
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
    // Bounded gap queries must return actual committed gapCoverage in local
    // (left,right] coordinates. Do not derive scan evidence from filtered rows.
    // Native range reconciliation remains Rust-owned; browser commits cannot stand
    // in for the native path. Gap interval SSE belongs to mounted components,
    // not this source. The source owns only its thread-bound tomb subscription.
    // Mixed cached/network history is required; do not require an all-gap interval.
    // Validate scan progress, commit through repo, return raw committed messages and
    // server gaps with explicit directional evidence. Empty items never prove an edge.
    // For a window's left-side query, end <= 0 returns items=[] and hasOld=false
    // without repository/network I/O. Query the right side independently; do not
    // infer hasNew from the left boundary or from an empty response.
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
    const request = new AbortController();
    const signal = AbortSignal.any([parent, request.signal]);
    const abort = () => subscriber.complete();
    signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return work(signal);
      })
      .catch((error): MessagePageResult => ({ kind: 'error', error }))
      .then((result) => {
        if (subscriber.closed || signal.aborted) return;
        subscriber.next(result);
        subscriber.complete();
      });
    return () => {
      signal.removeEventListener('abort', abort);
      request.abort();
    };
  });
}
