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
import { statusRingTemplate } from '../../lib/status-ring';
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
        box-sizing: border-box;
        height: 44px;
        min-height: 44px;
        padding: 8px var(--chat-timeline-inset-inline);
      }
      .qc-demand {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 28px;
      }
      .qc-pill {
        box-sizing: border-box;
        height: 28px;
        min-width: 28px;
        padding: 0;
        border-radius: var(--app-radius-pill);
        border: 1px solid var(--chat-timeline-pill-border);
        background: var(--chat-timeline-pill-bg);
        box-shadow: var(--chat-timeline-pill-shadow);
        color: var(--chat-timeline-pill-text);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: default;
        transition:
          color var(--app-motion-fast) var(--app-ease-standard),
          background var(--app-motion-instant) var(--app-ease-standard);
      }
      .qc-pill--gap {
        padding: 0 12px;
      }
      .qc-pill:disabled {
        opacity: 1;
      }
      .qc-pill[data-state='failed'] {
        color: var(--app-warning);
        cursor: pointer;
      }
      .qc-pill[data-state='failed']:hover {
        background: var(--app-hover);
      }
      .qc-pill[data-state='failed']:active {
        background: var(--app-pressed);
      }
      .qc-pill[data-state='failed']:focus-visible {
        outline: 2px solid var(--app-focus-ring);
        outline-offset: 2px;
      }
      .ic {
        width: 16px;
        height: 16px;
        display: block;
        overflow: visible;
      }
      .spin {
        transform-box: fill-box;
        transform-origin: center;
        animation: qc-spin 1.6s linear infinite;
        opacity: 0;
        transition: opacity 0.24s cubic-bezier(0.2, 0, 0, 1);
      }
      .track {
        fill: none;
        stroke: color-mix(in srgb, currentColor 22%, transparent);
        stroke-width: 3;
      }
      .arc {
        fill: none;
        stroke: currentColor;
        stroke-width: 3;
        stroke-linecap: round;
        stroke-dasharray: 24 76;
        animation: qc-arc 1.4s ease-in-out infinite;
      }
      .retry-ring {
        fill: none;
        stroke: currentColor;
        stroke-width: 2.8;
        stroke-linecap: round;
        stroke-linejoin: round;
        stroke-dasharray: 100;
        stroke-dashoffset: 100;
        opacity: 0;
        transition:
          opacity 0.32s cubic-bezier(0.2, 0, 0, 1),
          stroke-dashoffset 0.32s cubic-bezier(0.2, 0, 0, 1);
      }
      .qc-pill[data-state='loading'] .spin {
        opacity: 1;
      }
      .qc-pill[data-state='failed'] .retry-ring {
        opacity: 1;
        stroke-dashoffset: 0;
        transition-delay: 0.12s;
      }
      .dots {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 16px;
      }
      .dots i {
        display: block;
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: currentColor;
        animation: qc-dot-pulse 1100ms ease-in-out infinite;
      }
      .dots i:nth-child(2) {
        animation-delay: 140ms;
      }
      .dots i:nth-child(3) {
        animation-delay: 280ms;
      }
      .qc-pill[data-state='failed'] .dots i {
        animation: none;
      }
      @keyframes qc-spin {
        to {
          transform: rotate(360deg);
        }
      }
      @keyframes qc-arc {
        0%,
        100% {
          stroke-dasharray: 18 82;
        }
        50% {
          stroke-dasharray: 34 66;
        }
      }
      @keyframes qc-dot-pulse {
        0%,
        100% {
          transform: scale(0.65);
          opacity: 0.42;
        }
        50% {
          transform: scale(1);
          opacity: 1;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .qc-pill,
        .spin,
        .retry-ring {
          transition: none;
        }
        .spin,
        .arc,
        .dots i {
          animation: none;
        }
        .arc {
          stroke-dasharray: 30 70;
        }
      }
    `,
  ],
  template: `
    <div class="qc-demand" role="status" [attr.aria-busy]="!failed()">
      @if (entry().kind === 'quote-chain-gap') {
        <button
          type="button"
          class="qc-pill qc-pill--gap"
          [attr.data-state]="failed() ? 'failed' : 'loading'"
          [disabled]="!failed()"
          [attr.aria-label]="
            failed()
              ? ('chat.serverGapPending' | transloco) + '. ' + ('common.retry' | transloco)
              : ('chat.serverGapPending' | transloco)
          "
          [attr.title]="failed() ? ('common.retry' | transloco) : null"
          (click)="retry()"
        >
          <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
        </button>
      } @else {
        <button
          type="button"
          class="qc-pill"
          [attr.data-state]="failed() ? 'failed' : 'loading'"
          [disabled]="!failed()"
          [attr.aria-label]="failed() ? ('common.retry' | transloco) : null"
          [attr.title]="failed() ? ('common.retry' | transloco) : null"
          (click)="retry()"
        >
          <svg class="ic" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            ${statusRingTemplate('spin', 'track', 'arc')}
            <path
              class="retry-ring"
              d="M21 12a9 9 0 1 1-2.64-6.36L21 8.28M21 3.5v4.78h-4.78"
              pathLength="100"
            />
          </svg>
        </button>
      }
    </div>
  `,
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
