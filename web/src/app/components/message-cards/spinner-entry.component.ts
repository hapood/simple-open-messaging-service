import type { MessageDeletionType } from '../../../../../shared/message-tomb';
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
      @if (state() === 'failed') {
        <button type="button" (click)="retry()">{{ 'common.retry' | transloco }}</button>
      } @else if (state() === 'loading') {
        <span class="indicator" aria-hidden="true"></span>
      }
    </div>
  `,
})
export class SpinnerEntryComponent {
  readonly data = input.required<SpinnerEntry>();
  private readonly source = inject(CbSource);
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
  private pending: SpinnerChange | null = null;
  private readonly requestTombs = new Map<number, MessageDeletionType>();

  private readonly requestIdentity = computed(() => this.data(), {
    equal: (a, b) => a.renderId === b.renderId && a.slot === b.slot && a.requestId === b.requestId &&
      a.direction === b.direction && a.cursor === b.cursor,
  });

  constructor() {
    this.messages.tomb.subscribe((seqs) => this.recordTombs(seqs));
    effect((onCleanup) => {
      const entry = this.requestIdentity();
      const source = this.source;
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
          const seqs = this.requestTombs;
          this.pending = seqs.size > 0
            ? {
                ...change,
                items: change.items.filter((item) => !('seq' in item) || !seqs.has(item.seq)),
              }
            : change;
          this.requestTombs.clear();
          this.state.set('ready');
          this.change.emit(this.pending);
        },
        () => {
          this.pending = null;
          this.requestTombs.clear();
          if (binding.aborted) return;
          this.state.set('failed');
        },
      );
      this.consumer = consumer;
      const stop = () => {
        consumer.destroy();
        this.consumer = null;
        this.pending = null;
        this.requestTombs.clear();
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
    if (this.state() === 'loading') {
      for (const [seq, type] of seqs) this.requestTombs.set(seq, type);
      return;
    }
    const pending = this.pending;
    if (!pending) return;
    const items = pending.items.filter((item) => !('seq' in item) || !seqs.has(item.seq));
    if (items.length === pending.items.length &&
        items.every((message, index) => message === pending.items[index])) return;
    // Preserve terminal evidence even when tombs remove every delivered message.
    this.pending = { ...pending, items };
    this.change.emit(this.pending);
  }

  retry(): void {
    if (this.bindingSignal().aborted || this.state() !== 'failed') return;
    this.state.set('loading');
    this.consumer?.retry();
  }
}
