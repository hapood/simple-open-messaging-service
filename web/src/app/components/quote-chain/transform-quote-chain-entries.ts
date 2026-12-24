import type { Signal } from '@angular/core';
import type {
  QuoteChainPage,
  QuoteChainRequest,
} from '../../../../../shared/quote-chain';
import type {
  EntryChange,
  MessageEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { uuid } from '../../lib/uuid';
import type { SourceMessage } from '../message-thread/source-message';
import { consumeRecords } from '../message-thread/chatbox-pending-changes';
import {
  ChatboxPadding,
  type ChatboxPaddingHeights,
} from '../message-thread/chatbox-padding';
import type { PaddingChange } from '../message-thread/chatbox-padding.contract';

type Page = QuoteChainPage<SourceMessage>;
type Demand = {
  kind: 'quote-chain-window' | 'quote-chain-spinner' | 'quote-chain-gap';
  renderId: string;
  request: QuoteChainRequest;
};
export type QuoteChainEntry =
  | MessageEntry
  | Demand
  | { kind: 'missing'; renderId: string };
export type QuoteChainChange =
  | EntryChange
  | { kind: 'page'; renderId: string; page: Page }
  | { kind: 'top-spinner'; renderId: string; page: Page };

/** Binding-scoped reference transform. A page can only replace its own demand. */
export class QuoteChainEntries {
  private readonly pending = new Map<string, QuoteChainChange>();
  private spinner?: Extract<QuoteChainChange, { kind: 'top-spinner' }>;
  private readonly padding = new ChatboxPadding();
  private readonly visited = new Set<number>();
  private applying = false;
  private current: readonly QuoteChainEntry[];

  constructor(
    request: QuoteChainRequest,
    private readonly selections: Signal<ReadonlySet<number>>,
    private readonly isSelf: (message: SourceMessage) => boolean,
  ) {
    this.current = [{ kind: 'quote-chain-window', renderId: uuid(), request }];
  }

  get entries() {
    return this.current;
  }
  get hasPending() {
    return !!this.spinner || this.pending.size > 0 || this.padding.hasPending;
  }

  reqChange(change: QuoteChainChange) {
    if (change.kind === 'top-spinner') {
      this.spinner = change;
      return;
    }
    this.pending.set(change.renderId, change);
  }
  requestPadding(change: PaddingChange) {
    this.padding.request(change);
  }

  check(
    active: boolean,
    moving: boolean,
    highlighting: boolean,
    capture: () => number,
    commit: (
      entries: readonly QuoteChainEntry[] | undefined,
      split: number,
      heights?: ChatboxPaddingHeights,
      previous?: ChatboxPaddingHeights,
    ) => void,
    trigger?: 'top-spinner',
  ) {
    if (!active || this.applying || !this.hasPending) return;
    this.applying = true;
    try {
      const spinner = trigger && !highlighting ? this.spinner : undefined;
      const batch =
        trigger || moving || highlighting
          ? new Map<string, QuoteChainChange>()
          : new Map(this.pending);
      if (spinner) batch.set(spinner.renderId, spinner);
      const next: QuoteChainEntry[] = [];
      const added = new Set<number>();
      let split = 0;
      if (batch.size) {
        const anchor = capture();
        for (const [index, entry] of this.current.entries()) {
          const change = batch.get(entry.renderId);
          if (
            (change?.kind === 'page' &&
              (entry.kind === 'quote-chain-gap' ||
                entry.kind === 'quote-chain-window')) ||
            (change?.kind === 'top-spinner' &&
              entry.kind === 'quote-chain-spinner')
          ) {
            this.appendPage(next, entry, change.page, added);
          } else if (
            entry.kind === 'message' &&
            change &&
            change.kind !== 'page' &&
            change.kind !== 'top-spinner'
          ) {
            if (change.kind === 'replace') {
              const [message] = change.items;
              if (
                change.items.length !== 1 ||
                !message ||
                !('seq' in message) ||
                message.seq !== entry.message.seq ||
                message.threadId !== entry.message.threadId
              )
                throw new Error('Invalid reference replacement');
              next.push({ ...entry, message });
            }
          } else next.push(entry);
          if (index < anchor) split = next.length;
        }
      }
      const apply = (
        heights?: ChatboxPaddingHeights,
        previous?: ChatboxPaddingHeights,
      ) => commit(batch.size ? next : undefined, split, heights, previous);
      if (!this.padding.check(true, apply) && batch.size) apply();
      if (batch.size) {
        this.current = next;
        for (const seq of added) this.visited.add(seq);
        if (spinner) {
          if (this.spinner === spinner) this.spinner = undefined;
        } else consumeRecords(this.pending, batch);
      }
    } finally {
      this.applying = false;
    }
  }

  private appendPage(
    next: QuoteChainEntry[],
    demand: Demand,
    page: Page,
    added: Set<number>,
  ) {
    const { request } = demand;
    const oldest = page.items[0];
    if (oldest?.kind === 'syncing') {
      const anchor = request.target;
      // A pending retry must keep its existing subscription. Remounting the
      // same gap would turn every initial notification into another request.
      if (
        demand.kind === 'quote-chain-gap' &&
        anchor.kind === 'origin' &&
        anchor.namespaceId === oldest.target.namespaceId &&
        anchor.originSeq === oldest.target.originSeq
      ) {
        if (page.items.length !== 1) throw new Error('Cyclic reference gap');
        next.push(demand);
        return;
      }
      next.push({
        kind: 'quote-chain-gap',
        renderId: uuid(),
        request: { ...request, target: oldest.target },
      });
    } else if (oldest?.kind === 'missing') {
      next.push({ kind: 'missing', renderId: uuid() });
    } else if (page.hasMore) {
      const target = oldest?.message.quoteTarget;
      if (!target) throw new Error('Missing quote chain continuation');
      next.push({
        kind: 'quote-chain-spinner',
        renderId: uuid(),
        request: { ...request, target },
      });
    }
    for (const item of page.items) {
      if (item.kind !== 'message') {
        if (item !== oldest)
          throw new Error('Invalid reference terminal position');
        continue;
      }
      const message = item.message;
      if (
        message.threadId !== request.threadId ||
        this.visited.has(message.seq) ||
        added.has(message.seq)
      )
        throw new Error('Invalid or cyclic reference page');
      added.add(message.seq);
      next.push({
        kind: 'message',
        renderId: uuid(),
        message,
        selections: this.selections,
        view: {
          isSelf: this.isSelf(message),
          isShowHead: true,
          hasAvatarColumn: true,
          isGroupStart: true,
          groupPosition: 'single',
        },
      });
    }
  }
}
