import type { Observable } from 'rxjs';
import { SourceTombs, type TombCommit } from '../message-thread/source-tombs';
import type {
  HistoryAnchor,
  QuoteChainPage,
  QuoteChainRequest,
  QuoteOutcome,
} from '../../../../../shared/quote-chain';
import {
  awaitAbortable,
  firstValueFromAbortable,
} from '../../lib/async/cancellation-scope';
import { BusinessCode } from '../../services/biz-code';
import type { MessageRepository } from '../../services/message-repository.service';
import type { MsgService } from '../../services/message.service';
import type { Message } from '../../services/model';
import {
  parseSourceMessage,
  type SourceMessage,
} from '../message-thread/source-message';

type Page = QuoteChainPage<SourceMessage>;
type Cache = Pick<MessageRepository, 'readQuoteTarget' | 'commitTargets'>;

function validCoordinate(n: number, min = 1): boolean {
  return Number.isInteger(n) && n >= min && n <= 2_147_483_647;
}

function key(target: HistoryAnchor): string {
  if (target.kind === 'local' && validCoordinate(target.seq))
    return `0:${target.seq}`;
  if (
    target.kind === 'origin' &&
    validCoordinate(target.namespaceId, 0) &&
    validCoordinate(target.originSeq)
  ) {
    return `${target.namespaceId}:${target.originSeq}`;
  }
  throw new Error('Invalid reference coordinate');
}

function aliases(row: Message, threadId: number): string[] {
  if (row.threadId !== threadId || !validCoordinate(row.seq))
    throw new Error('Invalid reference message');
  const keys = [`0:${row.seq}`];
  if (row.publisherNamespaceId !== 0 && row.originSeq !== null) {
    keys.push(
      key({
        kind: 'origin',
        namespaceId: row.publisherNamespaceId,
        originSeq: row.originSeq,
      }),
    );
  }
  return keys;
}

/** The binding owns requests and live tombs. Sparse evidence belongs to storage. */
export class QuoteChainSource {
  private readonly lifetime = new AbortController();

  readonly tombs: SourceTombs['changes'];
  private readonly signal: AbortSignal;
  private readonly deleted = new Set<number>();

  constructor(
    private readonly repo: Cache,
    private readonly transport: Pick<MsgService, 'queryQuoteChain'>,
    private readonly threadId: number,
    binding: AbortSignal,
    commits: Observable<TombCommit>,
  ) {
    binding.throwIfAborted();
    this.signal = AbortSignal.any([binding, this.lifetime.signal]);
    this.tombs = new SourceTombs(commits, this.signal, threadId).changes;
    this.tombs.subscribe((batch) => {
      for (const seq of batch.keys()) this.deleted.add(seq);
    });
    this.signal.addEventListener(
      'abort',
      () => {
        this.deleted.clear();
      },
      { once: true },
    );
  }

  isDeleted(seq: number) {
    return this.deleted.has(seq);
  }

  destroy(): void {
    this.lifetime.abort();
  }

  private begin(
    request: QuoteChainRequest,
    consumer: AbortSignal,
  ): AbortSignal {
    const signal = AbortSignal.any([this.signal, consumer]);
    signal.throwIfAborted();
    if (
      request.threadId !== this.threadId ||
      !validCoordinate(request.threadId) ||
      !Number.isInteger(request.take) ||
      request.take < 1 ||
      request.take > 50
    ) {
      throw new RangeError('Invalid reference request');
    }
    key(request.target);
    return signal;
  }

  async queryLocalQuoteChain(
    request: QuoteChainRequest,
    consumer: AbortSignal,
  ): Promise<Page> {
    const signal = this.begin(request, consumer);
    const { threadId, take } = request;
    const items: Page['items'] = [];
    const seen = new Set<string>();
    let target: HistoryAnchor | undefined = request.target;
    while (target && !seen.has(key(target))) {
      if (items.length === take)
        return { items: items.reverse(), hasMore: true };
      const slot = await awaitAbortable(
        this.repo.readQuoteTarget(threadId, target),
        signal,
      );
      signal.throwIfAborted();
      if (slot?.kind !== 'message') {
        if (slot) items.push(slot);
        return { items: items.reverse(), hasMore: slot?.kind !== 'missing' };
      }
      const row = slot.message;
      const coordinates = aliases(row, threadId);
      if (!coordinates.includes(key(target)))
        throw new Error('Mismatched cached target');
      if (row.isDeleted || this.isDeleted(row.seq)) {
        items.push({ kind: 'missing', target });
        break;
      }
      for (const coordinate of coordinates) seen.add(coordinate);
      const message = parseSourceMessage(row);
      items.push({ kind: 'message', message });
      target = message.quoteTarget;
    }
    return { items: items.reverse(), hasMore: false };
  }

  async queryServerQuoteChain(
    request: QuoteChainRequest,
    consumer: AbortSignal,
  ): Promise<Page> {
    const signal = this.begin(request, consumer);
    const response = await firstValueFromAbortable(
      this.transport.queryQuoteChain(request),
      signal,
    );
    signal.throwIfAborted();
    const page = response.data;
    if (
      response.code !== BusinessCode.OK ||
      !page ||
      !Array.isArray(page.items) ||
      page.items.length > request.take ||
      typeof page.hasMore !== 'boolean'
    ) {
      throw new Error('Invalid reference response');
    }
    const { threadId } = request;
    const rows: Message[] = [];
    const parsed = new Map<number, SourceMessage>();
    const seen = new Set<string>();
    let expected: HistoryAnchor | undefined = request.target;
    let outcome: QuoteOutcome | undefined;
    for (const item of page.items) {
      if (outcome || !expected) throw new Error('Reference after chain end');
      if (item.kind === 'message') {
        const row = item.message;
        const coordinates = aliases(row, threadId);
        if (
          row.isDeleted ||
          coordinates.some((k) => seen.has(k)) ||
          !coordinates.includes(key(expected))
        ) {
          throw new Error('Invalid quote chain');
        }
        for (const coordinate of coordinates) seen.add(coordinate);
        const message = parseSourceMessage(row);
        parsed.set(row.seq, message);
        rows.push(row);
        expected = message.quoteTarget;
      } else {
        if (item.kind !== 'missing' && item.kind !== 'syncing')
          throw new Error('Unknown reference outcome');
        if (
          item.kind === 'syncing' &&
          (item.target.kind !== 'origin' || !item.target.namespaceId)
        )
          throw new Error('Invalid synchronization target');
        if (key(expected) !== key(item.target))
          throw new Error('Mismatched reference outcome');
        outcome = item;
      }
    }

    // Sparse commits return only live rows, possibly reordered or corrected.
    // A suppressed target cuts off the entire deeper branch, not just its slot.
    if (!rows.length && !outcome) throw new Error('Missing requested target');
    const { messages: committed, target: terminal } = await awaitAbortable(
      outcome
        ? this.repo.commitTargets(rows, { threadId, outcome })
        : this.repo.commitTargets(rows),
      signal,
    );
    signal.throwIfAborted();
    const live = new Map<number, Message>();
    for (const row of committed) {
      if (
        row.threadId !== threadId ||
        row.isDeleted ||
        !parsed.has(row.seq) ||
        live.has(row.seq)
      )
        throw new Error('Invalid reference commit');
      live.set(row.seq, row);
    }
    const items: Page['items'] = [];
    let hasMore = page.hasMore;
    let target: HistoryAnchor | undefined = request.target;
    for (const raw of rows) {
      const row = live.get(raw.seq);
      if (!row || this.isDeleted(raw.seq)) {
        items.push({
          kind: 'missing',
          target: target ?? { kind: 'local', seq: raw.seq },
        });
        return { items: items.reverse(), hasMore: false };
      }
      const decoded = parsed.get(row.seq);
      const { content, contentType, ...metadata } = row;
      const message =
        decoded && content === raw.content && contentType === raw.contentType
          ? { ...decoded, ...metadata }
          : parseSourceMessage(row);
      items.push({ kind: 'message', message });
      target = message.quoteTarget;
    }
    if (!target) hasMore = false;
    if (outcome) {
      const slot = terminal;
      if (!slot) throw new Error('Missing committed quote target');
      if (slot.kind === 'message') {
        const row = slot.message;
        const coordinates = aliases(row, threadId);
        if (
          !coordinates.includes(key(outcome.target)) ||
          coordinates.some((k) => seen.has(k))
        )
          throw new Error('Invalid committed quote target');
        if (row.isDeleted || this.isDeleted(row.seq)) {
          items.push({ kind: 'missing', target: outcome.target });
          hasMore = false;
        } else {
          const message = parseSourceMessage(row);
          items.push({ kind: 'message', message });
          hasMore =
            !!message.quoteTarget && !seen.has(key(message.quoteTarget));
        }
      } else {
        if (key(slot.target) !== key(outcome.target))
          throw new Error('Mismatched committed quote target');
        items.push(slot);
        hasMore = slot.kind === 'syncing';
      }
    }
    return { items: items.reverse(), hasMore };
  }
}
