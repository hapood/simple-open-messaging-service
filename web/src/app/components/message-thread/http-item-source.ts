import { parseSourceMessage, type SourceMessage } from './source-message';
import type { Message } from '../../services/model';
import type { TombCommit } from './source-tombs';
import { QuoteChainSource } from '../quote-chain/quote-chain-source';
import type { HistoryAnchor } from '../../../../../shared/quote-chain';
import type { QuotePreviewData } from '../../lib/chat-box/chatbox-entry.contract';
import type { ActivityRequest, ActivityResult } from './activity-entry';
import { Observable } from 'rxjs';
import { historyPageProgress } from '../../../../../shared/history-page-progress';
import { projectBoundedLocalInterval } from '../../lib/chat-box/local-gap-projection';
import {
  reduceMessageRanges,
  type MessageInterval,
} from '../../services/message-range';
import type {
  MessageHistoryBackendRequest,
  MsgService,
} from '../../services/message.service';
import { BusinessCode } from '../../services/biz-code';
import {
  awaitAbortable,
  firstValueFromAbortable,
} from '../../lib/async/cancellation-scope';
import type { MessageRepository } from '../../services/message-repository.service';
import type { MessageInput, ServerGap } from '../message-cards/message-input';
import type {
  MessagePageResult,
  SourceWindowResult,
  WindowItem,
  CbSource,
  CbSourceWindowRequest,
  GapSource,
  GapPageRequest,
  GapPageResult,
} from '../../lib/chat-box/cb-source';

const CLIENT_FEED_CURSOR_UNAVAILABLE = 30006;
type Direction = 'older' | 'newer';
type Page = Parameters<MessageRepository['commitMessagePage']>[0];

type HistoryQuery =
  | CbSourceWindowRequest
  | { kind: 'older'; before: number; count: number }
  | { kind: 'newer'; after: number; count: number }
  | { kind: 'activity'; start: number; end: number; count: number }
  | { kind: 'gap-newer'; after: number; through: number; count: number }
  | { kind: 'gap-older'; before: number; through: number; count: number };

type HistoryItem = Message | ServerGap;

interface HistoryResult {
  /** Ordered slots from cache and any fetched pages, including server gaps. */
  items: HistoryItem[];
  /** Only uncommitted pages. Cached slots are never written back. */
  pendingPages: readonly Page[];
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
  private readonly quotes: QuoteChainSource;
  readonly tombs: QuoteChainSource['tombs'];
  private readonly cancellation = new AbortController();
  private readonly signal: AbortSignal;
  private readonly onLifetimeAbort = (): void => this.destroy();

  constructor(
    private readonly threadId: number,
    private readonly repo: MessageRepository,
    signal: AbortSignal,
    tombCommits: Observable<TombCommit>,
    private readonly transport: Pick<
      MsgService,
      'queryBySeqs' | 'queryMessageHistoryPage' | 'queryQuoteChain'
    >,
  ) {
    signal.throwIfAborted();
    this.signal = AbortSignal.any([signal, this.cancellation.signal]);
    this.quotes = new QuoteChainSource(repo, transport, threadId, this.signal, tombCommits);
    this.tombs = this.quotes.tombs;
    this.signal.addEventListener('abort', this.onLifetimeAbort, { once: true });
    // Conversation latest seq/author notifications belong to Chatbox, which
    // subscribes before creating this source. No source head mirror or relay.
  }

  /** Sparse lookups never establish directional coverage. Only live committed slots are returned. */
  async readTargets(
    seqs: readonly number[],
    consumer: AbortSignal,
  ): Promise<SourceMessage[]> {
    const signal = AbortSignal.any([this.signal, consumer]);
    signal.throwIfAborted();
    const slots = new Map<number, SourceMessage>();
    const ordered = [...new Set(seqs)];
    if (ordered.some((seq) => !Number.isSafeInteger(seq) || seq <= 0))
      throw new Error('Invalid source sequence');
    for (let offset = 0; offset < ordered.length; offset += 100) {
      const batch = ordered.slice(offset, offset + 100);
      const cached = await awaitAbortable(
        Promise.all(
          batch.map((seq) => this.repo.getCachedMessage(this.threadId, seq)),
        ),
        signal,
      );
      signal.throwIfAborted();
      const missing = new Set<number>();
      for (const [i, seq] of batch.entries()) {
        const row = cached[i];
        if (!row) missing.add(seq);
        else if (row.threadId !== this.threadId || row.seq !== seq)
          throw new Error('Invalid cached coordinate');
        else if (!row.isDeleted) slots.set(seq, parseSourceMessage(row));
      }
      if (!missing.size) continue;
      const response = await firstValueFromAbortable(
        this.transport.queryBySeqs(this.threadId, [...missing]),
        signal,
      );
      signal.throwIfAborted();
      if (
        response?.code !== BusinessCode.OK ||
        !Array.isArray(response.data?.messages)
      )
        throw new Error('Sparse message query failed');
      const rows = response.data.messages;
      const candidates = new Map<number, Message>();
      for (const row of rows) {
        if (
          row.threadId !== this.threadId ||
          row.isDeleted ||
          !missing.delete(row.seq)
        )
          throw new Error('Invalid sparse message response');
        candidates.set(row.seq, row);
        slots.set(row.seq, parseSourceMessage(row));
      }
      if (!rows.length) continue;
      signal.throwIfAborted();
      const { messages: committed } = await awaitAbortable(
        this.repo.commitTargets(rows),
        signal,
      );
      signal.throwIfAborted();
      for (const row of committed) {
        const raw = candidates.get(row.seq);
        if (!raw || row.threadId !== this.threadId || row.isDeleted)
          throw new Error('Invalid sparse commit');
        candidates.delete(row.seq);
        const parsed = slots.get(row.seq);
        if (
          parsed &&
          raw.contentType === row.contentType &&
          raw.content === row.content
        ) {
          const { content, contentType, ...metadata } = row;
          slots.set(row.seq, { ...parsed, ...metadata });
        } else slots.set(row.seq, parseSourceMessage(row));
      }
      for (const seq of candidates.keys()) slots.delete(seq);
    }
    return ordered.flatMap((seq) => slots.get(seq) ?? []);
  }

  async loadWindow(
    request: CbSourceWindowRequest,
    signal: AbortSignal,
  ): Promise<SourceWindowResult> {
    const work = AbortSignal.any([this.signal, signal]);
    work.throwIfAborted();
    const { repo, threadId } = this;
    const [ranges, head] = await awaitAbortable(Promise.all([
      repo.getMessageRanges(threadId), repo.getMessageEndSeq(threadId),
    ]), work);
    const cacheEnd = ranges.reduce((end, range) => Math.max(end, range.right), 0);
    // The requested coordinate is evidence of demand, not evidence of coverage.
    const right = Math.max(head ?? 0, cacheEnd, request.kind === 'around' ? request.messageId : 0);
    const seam = request.kind === 'around' ? Math.max(0, request.messageId - 1)
      : request.kind === 'latest' ? right : 0;
    const side = async (older: boolean, count: number) => {
      const left = older ? 0 : seam;
      const end = older ? seam : right;
      if (left >= end) return { rows: [], boundary: older ? left : end };
      const rows = await awaitAbortable(repo.queryCachedMessages(
        threadId, older ? 'desc' : 'asc', count + 1, older ? end + 1 : left,
      ), work);
      const extra = rows[count];
      return { rows: rows.slice(0, count), boundary: older ? extra?.seq ?? left : extra ? extra.seq - 1 : end };
    };
    const [before, after] = await Promise.all([
      side(true, request.kind === 'around' ? request.olderCount : request.count),
      side(false, request.kind === 'around' ? request.newerCount : request.count),
    ]);
    work.throwIfAborted();
    const slots = projectBoundedLocalInterval({
      left: before.boundary, right: after.boundary, ranges, messages: [...before.rows, ...after.rows],
    });
    const raw = slots.flatMap((slot): HistoryItem[] => slot.kind === 'message' ? [slot.message] : []);
    const decoded = await this.resolveHistoryItems({ items: raw, pendingPages: [], hasOld: false, hasNew: false }, work);
    const messages = new Map(decoded.flatMap(item => 'seq' in item ? [[item.seq, item] as const] : []));
    const items = slots.flatMap((slot): WindowItem[] => {
      if (slot.kind !== 'message') return [slot];
      const message = messages.get(slot.message.seq);
      return message ? [message] : [];
    });
    work.throwIfAborted();
    const split = items.findIndex(item => ('seq' in item ? item.seq : item.right) > seam);
    return {
      older: split < 0 ? items : items.slice(0, split),
      newer: split < 0 ? [] : items.slice(split),
      hasOld: before.boundary > 0,
      hasNew: after.boundary < right || head === undefined,
      cacheEnd,
    };
  }

  async queryWindow(request: CbSourceWindowRequest, signal: AbortSignal): Promise<SourceWindowResult> {
    const workSignal = AbortSignal.any([this.signal, signal]);
    workSignal.throwIfAborted();
    const result = await this.queryHistory(request, workSignal);
    const items = await this.resolveHistoryItems(result, workSignal);
    workSignal.throwIfAborted();
    const { hasOld, hasNew } = result;
    if (request.kind === 'start')
      return { older: [], newer: items, hasOld, hasNew };
    if (request.kind === 'latest')
      return { older: items, newer: [], hasOld, hasNew };
    const split = items.findIndex(
      (item) => ('seq' in item ? item.seq : item.right) >= request.messageId,
    );
    return split < 0
      ? { older: items, newer: [], hasOld, hasNew }
      : {
          older: items.slice(0, split),
          newer: items.slice(split),
          hasOld,
          hasNew,
        };
  }

  /** Retire only failed leftovers; in-flight sends belong to their own response. */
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
    const items = await this.resolveHistoryItems(result, workSignal);
    workSignal.throwIfAborted();
    return {
      kind: 'items',
      items,
      hasMore: query.kind === 'older' ? result.hasOld : result.hasNew,
    };
  }

  async requestActivity(
    request: ActivityRequest,
    signal: AbortSignal,
  ): Promise<ActivityResult> {
    const workSignal = AbortSignal.any([this.signal, signal]);
    workSignal.throwIfAborted();
    const result = await this.queryHistory(
      { kind: 'activity', start: request.start, end: request.end, count: 20 },
      workSignal,
    );
    const coverage = result.activityCoverage;
    if (
      !coverage ||
      coverage.coveredAfter < request.end ||
      coverage.coveredAfter > request.start
    )
      throw new Error('Missing or invalid Activity scan coverage');
    const items = await this.resolveHistoryItems(result, workSignal);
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

  async requestGapPage(
    request: GapPageRequest,
    signal: AbortSignal,
  ): Promise<GapPageResult> {
    const workSignal = AbortSignal.any([this.signal, signal]);
    workSignal.throwIfAborted();
    if (
      !Number.isSafeInteger(request.left) ||
      !Number.isSafeInteger(request.right) ||
      request.left < 0 ||
      request.right <= request.left ||
      request.right >= Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(request.count) ||
      request.count <= 0
    )
      throw new Error('Invalid bounded gap request');
    // Wire cursors are exclusive; the opposite through boundary is inclusive.
    const query: HistoryQuery =
      request.direction === 'newer'
        ? {
            kind: 'gap-newer',
            after: request.left,
            through: request.right,
            count: request.count,
          }
        : {
            kind: 'gap-older',
            before: request.right + 1,
            through: request.left + 1,
            count: request.count,
          };
    const result = await this.queryHistory(query, workSignal);
    const coverage = result.gapCoverage;
    if (
      !coverage ||
      !Number.isSafeInteger(coverage.scannedThrough) ||
      coverage.scannedThrough < request.left ||
      coverage.scannedThrough > request.right
    )
      throw new Error('Missing or invalid bounded gap coverage');
    const items = await this.resolveHistoryItems(result, workSignal);
    workSignal.throwIfAborted();
    return { items, ...coverage };
  }

  destroy(): void {
    this.quotes.destroy();
    this.signal.removeEventListener('abort', this.onLifetimeAbort);
    this.cancellation.abort();
  }

  private async resolveHistoryItems(
    { items, pendingPages }: HistoryResult,
    signal: AbortSignal,
  ): Promise<MessageInput[]> {
    signal.throwIfAborted();
    const slots = new Map<number, { raw: Message; message: SourceMessage }>();
    const decode = (raw: Message) => {
      if (raw.threadId !== this.threadId)
        throw new Error('History thread mismatch');
      const prior = slots.get(raw.seq);
      if (prior?.raw === raw) return;
      if (
        prior &&
        prior.raw.contentType === raw.contentType &&
        prior.raw.content === raw.content
      ) {
        const { content, contentType, ...metadata } = raw;
        slots.set(raw.seq, { raw, message: { ...prior.message, ...metadata } });
      } else slots.set(raw.seq, { raw, message: parseSourceMessage(raw) });
    };
    for (const item of items) if ('seq' in item) decode(item);
    for (const page of pendingPages) {
      if (page.threadId !== this.threadId)
        throw new Error('Page thread mismatch');
      for (const row of page.messages) decode(row);
    }
    // The page transaction applies tombs and returns only persisted live slots.
    // Replace candidate slots with that snapshot, never a later deletion read.
    for (const page of pendingPages) {
      signal.throwIfAborted();
      const committed = await awaitAbortable(
        this.repo.commitMessagePage(page, signal),
        signal,
      );
      signal.throwIfAborted();
      const persisted = new Map(
        committed.messages.map((row) => [row.seq, row]),
      );
      for (const { seq } of page.messages) {
        const row = persisted.get(seq);
        if (row) decode(row);
        else slots.delete(seq);
      }
    }
    const visible: MessageInput[] = [];
    for (const item of items) {
      if (!('seq' in item)) visible.push(item);
      else {
        const row = slots.get(item.seq)?.message;
        if (row && !row.isDeleted) visible.push(row);
      }
    }
    const reads = new Map<string, Promise<QuotePreviewData>>();
    const hydrated = await Promise.all(visible.map(async (item): Promise<MessageInput> => {
      if (!('seq' in item) || !item.quoteTarget) return item;
      const target = item.quoteTarget;
      const key = target.kind === 'local' ? `0:${target.seq}` : `${target.namespaceId}:${target.originSeq}`;
      let read = reads.get(key);
      if (!read) {
        read = this.readPreview(target, signal, 'local');
        reads.set(key, read);
      }
      return { ...item, previewData: await read };
    }));
    signal.throwIfAborted();
    // A target can be deleted while another lookup in this page is pending.
    return hydrated.map((item): MessageInput => {
      if (!('seq' in item) || !item.quoteTarget) return item;
      const target = item.quoteTarget;
      const seq = item.previewData?.kind === 'ready' ? item.previewData.message.seq : target.kind === 'local' ? target.seq : target.localSeq;
      return seq !== undefined && this.quotes.isDeleted(seq)
        ? { ...item, previewData: { kind: 'missing' } } : item;
    });
  }

  loadQuotePreview(target: HistoryAnchor, signal: AbortSignal): Promise<QuotePreviewData> {
    return this.readPreview(target, signal, 'server');
  }

  private async readPreview(target: HistoryAnchor, signal: AbortSignal, mode: 'local' | 'server'): Promise<QuotePreviewData> {
    const request = { threadId: this.threadId, target, take: 1 };
    try {
      const page = mode === 'local'
        ? await this.quotes.queryLocalQuoteChain(request, signal)
        : await this.quotes.queryServerQuoteChain(request, signal);
      const item = page.items[0];
      if (!item) return {kind: mode === 'local' ? 'loading' : 'failed'};
      return item.kind === 'message' ? {kind:'ready', message:item.message} : {kind:item.kind};
    } catch {
      signal.throwIfAborted();
      this.signal.throwIfAborted();
      return {kind:'failed'};
    }
  }

  private async queryHistory(
    query: HistoryQuery,
    signal: AbortSignal,
  ): Promise<HistoryResult> {
    const { threadId, repo, transport } = this;
    signal.throwIfAborted();
    const pendingPages: Page[] = [];
    const result: HistoryResult = {
      items: [],
      pendingPages,
      hasOld: false,
      hasNew: false,
    };
    if (query.kind === 'older' && query.before <= 1) return result;

    async function request(params: MessageHistoryBackendRequest) {
      signal.throwIfAborted();
      const { code, data } = await firstValueFromAbortable(
        transport.queryMessageHistoryPage(params),
        signal,
      );
      signal.throwIfAborted();
      if (
        code === CLIENT_FEED_CURSOR_UNAVAILABLE &&
        data &&
        'resumeAfter' in data
      ) {
        const { resumeAfter, resumeBefore } = data;
        if (
          Number.isSafeInteger(resumeAfter) &&
          resumeAfter >= 0 &&
          Number.isSafeInteger(resumeBefore) &&
          resumeBefore > resumeAfter
        )
          return { lower: resumeAfter, upper: resumeBefore - 1 };
      }
      if (
        code === BusinessCode.OK &&
        data &&
        'items' in data &&
        Array.isArray(data.items)
      )
        return data;
      throw new Error('Invalid message history response');
    }

    let lower = 0;
    let upper: number | undefined;
    const ranges = await awaitAbortable(
      repo.getMessageRanges(threadId),
      signal,
    );
    signal.throwIfAborted();

    // A rejected cursor supplies exclusive authorized bounds, not a page. Retry
    // only the intersection; never move the opposite end of a bounded demand.
    async function fetchPage(
      interval: MessageInterval,
      direction: Direction,
      count: number,
    ) {
      const older = direction === 'older';
      let { left, right } = interval;
      for (let attempt = 0; attempt < 2; attempt++) {
        const cursor = older ? right + 1 : left;
        const through = older ? left + 1 : right;
        const data = await request({
          threadId,
          take: Math.min(count, 50),
          through,
          ...(older ? { before: cursor } : { after: cursor }),
        });
        if ('lower' in data) {
          lower = data.lower;
          upper = data.upper;
          left = Math.max(left, lower);
          right = Math.min(right, upper);
          if (left >= right)
            return {
              items: [],
              hasMore: false,
              scannedThrough: older ? interval.left : interval.right,
            };
          if (left === interval.left && right === interval.right) break;
          continue;
        }
        const { scannedThrough, hasMore } = data;
        const { reported, scan } = historyPageProgress({
          direction,
          cursor,
          through,
          scannedThrough,
          hasMore,
          lower: left,
          upper: right,
        });
        const page: Page = { threadId, scan, gaps: [], messages: [] };
        if (upper !== undefined) page.messageEndSeq = upper;
        let previous = reported.left;
        for (const item of data.items) {
          if (item.kind === 'message') {
            const row = item.message;
            if (row.threadId !== threadId || row.seq <= previous)
              throw new Error('Invalid history message');
            page.messages.push(row);
            previous = row.seq;
          } else if (
            item.kind === 'gap' &&
            typeof item.recoverable === 'boolean' &&
            item.left >= previous
          ) {
            page.gaps.push({
              left: item.left,
              right: item.right,
              state: item.recoverable ? 'SERVER_PENDING' : 'SERVER_UNAVAILABLE',
            });
            previous = item.right;
          } else throw new Error('Invalid history item');
          if (previous > reported.right)
            throw new Error('History item outside reported scan');
        }
        // Bounded refreshes can cross cached rows. Use the repository's shared
        // precedence rules, without adding cached bodies to the write batch.
        const current = ranges.filter(
          (r) => r.left < scan.right && r.right > scan.left,
        );
        const merged = reduceMessageRanges({
          threadId,
          current,
          scan,
          gaps: page.gaps,
          messageSeqs: page.messages.map((row) => row.seq),
        });
        const messages = new Map(page.messages.map((row) => [row.seq, row]));
        if (current.some((r) => r.state === 'LOCAL_COVERED')) {
          let after = scan.left;
          while (after < scan.right) {
            const batch = await readLocal(after, scan.right, 'newer', 100);
            for (const row of batch)
              if (
                !messages.has(row.seq) &&
                current.some(
                  (r) =>
                    r.state === 'LOCAL_COVERED' &&
                    row.seq > r.left &&
                    row.seq <= r.right,
                )
              )
                messages.set(row.seq, row);
            if (batch.length < 100) break;
            after = batch[batch.length - 1].seq;
          }
        }
        const items = projectBoundedLocalInterval({
          ...scan,
          ranges: merged,
          messages: [...messages.values()],
        }).map((item) => {
          if (item.kind === 'localGap')
            throw new Error('Incomplete history scan');
          return item.kind === 'message' ? item.message : item;
        });
        pendingPages.push(page);
        return {
          items,
          hasMore,
          scannedThrough: older ? scannedThrough - 1 : scannedThrough,
        };
      }
      throw new Error('Message history cursor recovery failed');
    }

    async function readLocal(
      left: number,
      right: number,
      direction: Direction,
      take: number,
    ) {
      signal.throwIfAborted();
      const older = direction === 'older';
      const rows = await awaitAbortable(
        repo.queryCachedMessages(
          threadId,
          older ? 'desc' : 'asc',
          take,
          older ? right + 1 : left,
        ),
        signal,
      );
      signal.throwIfAborted();
      return rows.filter((row) => row.seq > left && row.seq <= right);
    }

    async function localPage(
      interval: MessageInterval,
      direction: Direction,
      count: number,
    ) {
      const { left, right } = interval;
      const rows = await readLocal(left, right, direction, count + 1);
      const extra = rows[count];
      const items = rows.slice(0, count);
      const older = direction === 'older';
      return {
        items: older ? items.reverse() : items,
        hasMore: !!extra,
        scannedThrough: older
          ? (extra?.seq ?? left)
          : extra
            ? extra.seq - 1
            : right,
      };
    }

    if (
      query.kind === 'activity' ||
      query.kind === 'gap-newer' ||
      query.kind === 'gap-older'
    ) {
      const interval =
        query.kind === 'activity'
          ? { left: query.end, right: query.start }
          : query.kind === 'gap-newer'
            ? { left: query.after, right: query.through }
            : { left: query.through - 1, right: query.before - 1 };
      const direction = query.kind === 'gap-newer' ? 'newer' : 'older';
      const covered = ranges.some(
        (range) =>
          range.state === 'LOCAL_COVERED' &&
          range.left <= interval.left &&
          range.right >= interval.right,
      );
      const { items, scannedThrough, hasMore } = covered
        ? await localPage(interval, direction, query.count)
        : await fetchPage(interval, direction, query.count);
      result.items = items;
      if (query.kind === 'activity')
        result.activityCoverage = {
          coveredAfter: hasMore ? scannedThrough : interval.left,
          hasMore,
        };
      else result.gapCoverage = { scannedThrough, hasMore };
      return result;
    }

    upper = await awaitAbortable(repo.getMessageEndSeq(threadId), signal);
    signal.throwIfAborted();
    // A stale local ceiling must not truncate an explicit window request.
    if (upper !== undefined && query.kind === 'around') upper = Math.max(upper, query.messageId);
    if (upper === undefined && query.kind !== 'older') {
      const bounds = await request({ threadId });
      if (!('lower' in bounds))
        throw new Error('Missing message history bounds');
      ({ lower, upper } = bounds);
    }

    // Project one local page plus a lookahead. Only unclassified portions
    // require HTTP; sparse bodies alone cannot establish coverage.
    async function querySide(
      direction: Direction,
      interval: MessageInterval,
      count: number,
    ) {
      const older = direction === 'older';
      const items: HistoryItem[] = [];
      let { left, right } = interval;
      right = Math.min(right, upper ?? right);
      left = Math.max(left, lower);
      if (left >= right) return { items, more: false };
      if (!count) return { items, more: true };
      const {
        items: messages,
        hasMore,
        scannedThrough,
      } = await localPage({ left, right }, direction, count);
      if (older) left = scannedThrough;
      else right = scannedThrough;
      const local = projectBoundedLocalInterval({
        left,
        right,
        ranges,
        messages,
      });
      for (const slot of older ? local.reverse() : local) {
        if (items.length >= count) return { items, more: true };
        if (slot.kind === 'localGap') {
          const page = await fetchPage(slot, direction, count - items.length);
          if (older) items.unshift(...page.items);
          else items.push(...page.items);
          if (page.hasMore) return { items, more: true };
        } else {
          const item = slot.kind === 'message' ? slot.message : slot;
          if (older) items.unshift(item);
          else items.push(item);
        }
      }
      return {
        items,
        more: hasMore || (!older && upper !== undefined && upper > right),
      };
    }
    const seam = query.kind === 'around' ? Math.max(0, query.messageId - 1) : 0;
    if (
      query.kind === 'latest' ||
      query.kind === 'older' ||
      query.kind === 'around'
    ) {
      const right =
        query.kind === 'older'
          ? query.before - 1
          : query.kind === 'latest'
            ? (upper ?? 0)
            : seam;
      if (right > lower) {
        const old = await querySide(
          'older',
          { left: lower, right },
          query.kind === 'around' ? query.olderCount : query.count,
        );
        result.items = old.items;
        result.hasOld = old.more;
      }
      result.hasNew = right < (upper ?? right);
    }
    if (
      query.kind === 'start' ||
      query.kind === 'newer' ||
      query.kind === 'around'
    ) {
      const left = query.kind === 'newer' ? query.after : seam;
      if (query.kind === 'newer') result.hasOld = left > lower;
      if (upper !== undefined && left < upper) {
        const next = await querySide(
          'newer',
          { left, right: upper },
          query.kind === 'around' ? query.newerCount : query.count,
        );
        result.items.push(...next.items);
        result.hasNew = next.more;
      } else result.hasNew = false;
    }
    return result;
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
