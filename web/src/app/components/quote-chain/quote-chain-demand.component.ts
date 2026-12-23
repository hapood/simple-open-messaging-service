import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { fromEvent, takeUntil, type Observable } from 'rxjs';
import { injectPlatform } from '../../services/platform-bridge';
import { SessionStateService } from '../../services/session-state.service';
import { GapDemand } from '../message-cards/gap-demand';
import type { MessageTombs } from '../message-cards/message-entry.directive';
import type { QuoteChainSource } from './quote-chain-source';
import type {
  QuoteChainChange,
  QuoteChainEntry,
} from './transform-quote-chain-entries';

type Page = Awaited<ReturnType<QuoteChainSource['queryServerQuoteChain']>>;
type Demand = Extract<QuoteChainEntry, { request: unknown }>;

/** One mounted demand owns its transport until the Entry is replaced, not until blur. */
@Component({
  selector: 'app-quote-chain-demand',
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host {
        display: block;
        text-align: center;
        min-height: 32px;
        line-height: 32px;
      }
      button {
        box-sizing: border-box;
        height: 32px;
        padding: 6px 8px;
        border: 0;
        line-height: 20px;
        vertical-align: top;
      }
      progress {
        display: inline-block;
        box-sizing: border-box;
        height: 16px;
        margin: 8px 0;
        vertical-align: top;
      }
    `,
  ],
  template: `@if (failed()) {
      <button type="button" (click)="retry()">
        {{ 'common.retry' | transloco }}
      </button>
    } @else if (entry().kind === 'quote-chain-gap') {
      <span role="status">{{ 'chat.serverGapPending' | transloco }}</span>
    } @else {
      <progress></progress>
    }`,
})
export class QuoteChainDemandComponent {
  readonly entry = input.required<Demand>();
  readonly source = input.required<QuoteChainSource>();
  readonly bindingSignal = input.required<AbortSignal>();
  readonly tombs = input.required<Observable<MessageTombs>>();
  readonly change = output<QuoteChainChange>();
  readonly failed = signal(false);
  private readonly attempt = signal(0);
  private readonly platform = injectPlatform();
  private readonly session = inject(SessionStateService);
  retry() {
    this.attempt.update((n) => n + 1);
  }

  constructor() {
    effect((cleanup) => {
      const entry = this.entry(),
        source = this.source(),
        binding = this.bindingSignal(),
        tombs = this.tombs();
      this.attempt();
      if (binding.aborted) return;
      const owner = new AbortController();
      const signal = AbortSignal.any([owner.signal, binding]);
      cleanup(() => owner.abort());
      const { request, renderId } = entry;
      let ready: Page | undefined;
      const receive = (page: Page) => {
        if (signal.aborted || this.entry() !== entry) return;
        this.failed.set(false);
        ready = page;
        // A deleted link cuts off its entire older branch, including further demand.
        for (let i = page.items.length - 1; i >= 0; i--) {
          const item = page.items[i];
          if (item.kind === 'message' && source.isDeleted(item.message.seq)) {
            ready = {
              items: [
                {
                  kind: 'missing',
                  target: { kind: 'local', seq: item.message.seq },
                },
                ...page.items.slice(i + 1),
              ],
              hasMore: false,
            };
            break;
          }
        }
        this.change.emit({
          kind: entry.kind === 'quote-chain-spinner' ? 'top-spinner' : 'page',
          renderId,
          page: ready,
        });
      };
      const fail = () => {
        if (!signal.aborted) this.failed.set(true);
      };
      this.failed.set(false);
      tombs.pipe(takeUntil(fromEvent(signal, 'abort'))).subscribe((batch) => {
        if (
          ready?.items.some(
            (item) => item.kind === 'message' && batch.has(item.message.seq),
          )
        )
          receive(ready);
      });
      untracked(() => {
        if (entry.kind !== 'quote-chain-gap') {
          void source
            .queryLocalQuoteChain(request, signal)
            .then((page) => {
              signal.throwIfAborted();
              // Show each available local prefix first. Only an uncovered seam needs HTTP.
              return page.items.length || !page.hasMore
                ? page
                : source.queryServerQuoteChain(request, signal);
            })
            .then(receive, fail);
          return;
        }
        const userId = this.session.account()?.userId;
        if (!userId || request.target.kind !== 'origin') return fail();
        const { namespaceId, originSeq } = request.target;
        try {
          const wakes = this.platform.historyInterval.observeOrigin(
            { threadId: request.threadId, namespaceId, originSeq },
            signal,
            userId,
          );
          new GapDemand(
            wakes,
            signal,
            () => source.queryServerQuoteChain(request, signal),
            receive,
            fail,
          );
        } catch {
          fail();
        }
      });
    });
  }
}
