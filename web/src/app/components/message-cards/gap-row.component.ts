import { GapDemand } from './gap-demand';
import { GapIntervalService } from './gap-interval.service';
import { requestGap } from './gap-request';
import { EntryResult } from './entry-result';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type {
  EntryChange,
  GapEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { GapSource } from '../../lib/chat-box/cb-source';
import type { WindowItem } from '../../lib/chat-box/cb-source';
import { MessageEntryDirective } from './message-entry.directive';

@Component({
  selector: 'app-gap-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  hostDirectives: [
    {
      directive: MessageEntryDirective,
      inputs: ['tombs', 'bindingSignal'],
    },
  ],
  styleUrl: './gap-row.component.scss',
  host: {
    '[attr.data-render-id]': 'entry().renderId',
    '[attr.data-subscription-state]': 'state()',
  },
  template: `
    <div
      class="cb-server-gap"
      [class.cb-server-gap--pending]="recoverable()"
      [class.cb-server-gap--unavailable]="!recoverable()"
    >
      @if (!recoverable()) {
        <div class="cb-server-gap__pill cb-server-gap__pill--unavailable" role="status">
          <svg class="cb-server-gap__unavail-ic" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" />
            <line x1="6.3" y1="6.3" x2="17.7" y2="17.7" />
          </svg>
          <span class="cb-server-gap__label">{{
            'chat.serverGapUnavailable' | transloco
          }}</span>
        </div>
      } @else {
        <button
          type="button"
          class="cb-server-gap__pod"
          [attr.data-state]="state()"
          [disabled]="state() !== 'failed'"
          [attr.aria-busy]="state() === 'loading'"
          [attr.aria-label]="
            state() === 'failed'
              ? ('chat.serverGapPending' | transloco) + '. ' + ('common.retry' | transloco)
              : ('chat.serverGapPending' | transloco)
          "
          [attr.title]="state() === 'failed' ? ('common.retry' | transloco) : null"
          (click)="retry()"
        >
          <span class="cb-server-gap__dots" aria-hidden="true"><i></i><i></i><i></i></span>
        </button>
      }
    </div>
  `,
})
export class GapRowComponent {
  private readonly messages = inject(MessageEntryDirective);
  readonly entry = input.required<GapEntry>();
  readonly source = input.required<GapSource>();
  readonly recoverable = computed(
    () => {
      const gap = this.entry().data;
      return gap.kind === 'localGap' || gap.state === 'SERVER_PENDING';
    },
  );
  /** Unbinding cancels work immediately, even if an exit animation retains the view. */
  readonly bindingSignal = this.messages.bindingSignal;
  readonly change = output<EntryChange>();
  readonly state = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  private readonly intervals = inject(GapIntervalService);
  readonly threadId = input.required<number>();
  private readonly retryRevision = signal(0);
  private consumer: GapDemand<readonly WindowItem[]> | null = null;
  private delivery: EntryResult<Extract<EntryChange, { kind: 'replace' }>> | null = null;
  private deliveryBinding: AbortSignal | null = null;

  private bindingDelivery(binding: AbortSignal) {
    if (this.deliveryBinding !== binding || !this.delivery) {
      this.delivery?.destroy();
      this.deliveryBinding = binding;
      this.delivery = new EntryResult<Extract<EntryChange, { kind: 'replace' }>>(
        (change) => {
          if (!binding.aborted && this.bindingSignal() === binding) this.change.emit(change);
        },
      );
    }
    return this.delivery;
  }

  private readonly requestIdentity = computed(
    () => {
      const entry = this.entry();
      return {
        renderId: entry.renderId,
        left: entry.data.left,
        right: entry.data.right,
        origin: entry.data.kind,
        recoverable: this.recoverable(),
      };
    },
    {
      equal: (a, b) =>
        a.renderId === b.renderId &&
        a.left === b.left &&
        a.right === b.right &&
        a.origin === b.origin && a.recoverable === b.recoverable,
    },
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.delivery?.destroy());
    // The directive subscribes once per binding, independently of activation.
    // Register before demand so synchronous/replayed tombs are retained as well.
    this.messages.tomb.subscribe((seqs) => {
      const binding = this.bindingSignal();
      if (!binding.aborted) this.bindingDelivery(binding).tombs(seqs);
    });
    effect((onCleanup) => {
      this.retryRevision();
      const threadId = this.threadId();
      const identity = this.requestIdentity();
      const entry = untracked(this.entry);
      const source = this.source();
      const bindingSignal = this.bindingSignal();
      if (!identity.recoverable || bindingSignal.aborted) return;
      const delivery = this.bindingDelivery(bindingSignal);
      const cancellation = new AbortController();
      const signal = AbortSignal.any([bindingSignal, cancellation.signal]);
      const gap = { ...entry.data };
      const consumer = new GapDemand(
        this.intervals.observe({ threadId, left: gap.left, right: gap.right }, signal),
        signal,
        () => { this.state.set('loading'); return requestGap(source, gap, signal); },
        (items) => {
          if (signal.aborted || this.bindingSignal() !== bindingSignal || this.requestIdentity() !== identity) return;
          this.state.set('ready');
          delivery.receive({
            kind: 'replace',
            renderId: entry.renderId,
            items,
          });
        },
        () => {
          if (signal.aborted || this.bindingSignal() !== bindingSignal || this.requestIdentity() !== identity) return;
          this.state.set('failed');
        },
      );
      this.consumer = consumer;
      const unbind = () => {
        cancellation.abort();
        consumer.destroy();
        this.consumer = null;
        this.state.set('idle');
      };
      bindingSignal.addEventListener('abort', unbind, { once: true });
      onCleanup(() => {
        bindingSignal.removeEventListener('abort', unbind);
        unbind();
      });
      untracked(() => {
        this.state.set('loading');

      });
    });
  }

  retry(): void {
    if (this.bindingSignal().aborted || this.state() !== 'failed') return;
    this.state.set('loading');
    this.retryRevision.update((revision) => revision + 1);
  }
}
