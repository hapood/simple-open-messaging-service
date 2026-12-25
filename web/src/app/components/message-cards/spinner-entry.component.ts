import { EntryResult } from './entry-result';
import type { MessageTombs } from './message-entry.directive';
import {
  ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { map } from 'rxjs';
import { MessageEntryDirective } from './message-entry.directive';
import { CbSource } from '../../lib/chat-box/cb-source';
import { PAGE_SIZE, type SpinnerEntry } from '../../lib/chat-box/chatbox-entry.contract';
import type { SpinnerChange } from '../message-thread/chatbox-auxiliary.contract';
import { MessageSubscription } from '../../lib/chat-box/message-subscription';
import { statusRingTemplate } from '../../lib/status-ring';

/** One mounted edge subscription. The component owns requests, not the scroll kernel. */
@Component({
  selector: 'app-spinner-entry',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  hostDirectives: [{
    directive: MessageEntryDirective,
    inputs: ['tombs', 'bindingSignal'],
  }],
  styleUrl: './spinner-entry.component.scss',
  host: {
    '[attr.data-render-id]': 'data().renderId',
    '[attr.data-auxiliary-slot]': 'data().slot',
    '[attr.data-subscription-state]': 'state()',
  },
  template: `
    <div class="spinner" role="status" [attr.aria-busy]="state() === 'loading'">
      @if (state() === 'loading' || state() === 'failed') {
        <button
          type="button"
          class="spinner-pill"
          [attr.data-state]="state()"
          [disabled]="state() !== 'failed'"
          [attr.aria-label]="state() === 'failed' ? ('common.retry' | transloco) : null"
          [attr.title]="state() === 'failed' ? ('common.retry' | transloco) : null"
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
export class SpinnerEntryComponent {
  readonly data = input.required<SpinnerEntry>();
  readonly source = input.required<CbSource>();
  private readonly messages = inject(MessageEntryDirective);
  readonly bindingSignal = this.messages.bindingSignal;
  // TODO: Store output under its admission key, then match request.renderId in
  // the all-Entry transform. Slots describe placement, never Entry identity.
  // Preserve request identity, fixed direction and captured previous-end or next-start
  // boundary. Fixed-direction requests extend continuously from the mounted edge;
  // they do not create the joining gaps used by 3dot catch-up. Page items/hasMore
  // suffice; do not add coverage metadata. hasMore
  // creates a same-direction edge spinner after replacement to continue loading;
  // do not turn remaining history into a synthetic gap. Preserve server gaps in
  // result.items independently; those mounted gaps own their interval requests.
  // Transform updates the middle of previous/current/next (nullable neighbours),
  // comparing the captured boundary with current neighbours rather than assuming
  // an asynchronous request's original neighbour still exists. Include captured
  // boundary/request identity in stale-result checks, not just cursor equality.
  readonly change = output<SpinnerChange>();
  readonly state = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  private consumer: MessageSubscription<SpinnerChange> | null = null;
  private readonly delivery = new EntryResult<SpinnerChange>((change) => this.change.emit(change));

  private readonly requestIdentity = computed(() => this.data(), {
    equal: (a, b) => a.renderId === b.renderId && a.slot === b.slot && a.requestId === b.requestId &&
      a.direction === b.direction && a.cursor === b.cursor,
  });

  constructor() {
    this.messages.tomb.subscribe((seqs) => this.recordTombs(seqs));
    effect((onCleanup) => {
      const entry = this.requestIdentity();
      const source = this.source();
      const binding = this.bindingSignal();
      if (binding.aborted) return;
      const consumer = new MessageSubscription<SpinnerChange>(
        'spinner',
        () => {
          const page = entry.direction === 'older'
            ? source.requestOlder(entry.cursor, PAGE_SIZE)
            : source.requestNewer(entry.cursor, PAGE_SIZE);
          return page.pipe(map((result): SpinnerChange => {
            if (result.kind === 'error') throw result.error;
            return {
              kind: 'spinner-result',
              request: entry,
              items: result.items,
              hasMore: result.hasMore,
            };
          }));
        },
        (change) => {
          if (binding.aborted) return;
          this.state.set('ready');
          this.delivery.receive(change);
        },
        () => {
          if (binding.aborted) return;
          this.state.set('failed');
        },
      );
      this.consumer = consumer;
      const stop = () => {
        consumer.destroy();
        this.consumer = null;
        this.state.set('idle');
      };
      binding.addEventListener('abort', stop, { once: true });
      onCleanup(() => {
        binding.removeEventListener('abort', stop);
        stop();
      });
      this.state.set('loading');
      consumer.mount();
    });
  }

  private recordTombs(seqs: MessageTombs): void {
    if (this.bindingSignal().aborted) return;
    this.delivery.tombs(seqs);
  }

  retry(): void {
    if (this.bindingSignal().aborted || this.state() !== 'failed') return;
    this.state.set('loading');
    this.consumer?.retry();
  }
}
