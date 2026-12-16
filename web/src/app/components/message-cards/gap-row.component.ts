import type { MessageDeletionType } from '../../../../../shared/message-tomb';
import type { MessageTombs } from './message-entry.directive';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { EntryChange, GapEntry } from '../../lib/chat-box/chatbox-entry.contract';
import { GapSource } from '../../lib/chat-box/cb-source';
import type { MessageInput } from './message-input';
import { MessageSubscription } from '../../lib/chat-box/message-subscription';
import { MessageEntryDirective } from './message-entry.directive';

@Component({
  selector: 'app-gap-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  hostDirectives: [{
    directive: MessageEntryDirective,
    inputs: ['tombs', 'bindingSignal'],
  }],
  styleUrl: './gap-row.component.scss',
  host: {
    '[attr.data-render-id]': 'entry().renderId',
    '[attr.data-subscription-state]': 'state()',
  },
  template: `
    <div class="cb-server-gap"
      [class.cb-server-gap--pending]="recoverable()"
      [class.cb-server-gap--unavailable]="!recoverable()">
      <span class="cb-server-gap__rule"></span>
      <span class="cb-server-gap__label" role="status">{{
        (recoverable() ? 'chat.serverGapPending' : 'chat.serverGapUnavailable') | transloco
      }}</span>
      @if (state() === 'failed') {
        <button type="button" (click)="retry()">{{ 'common.retry' | transloco }}</button>
      }
    </div>
  `,
})
export class GapRowComponent {
  private readonly messages = inject(MessageEntryDirective);
  readonly entry = input.required<GapEntry>();
  private readonly source = inject(GapSource);
  readonly recoverable = computed(() => this.entry().data.state === 'SERVER_PENDING');
  /** Unbinding cancels work immediately, even if an exit animation retains the view. */
  readonly bindingSignal = this.messages.bindingSignal;
  readonly change = output<EntryChange>();
  readonly state = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  private consumer: MessageSubscription<readonly MessageInput[]> | null = null;
  private pending: readonly MessageInput[] | null = null;
  private readonly requestTombs = new Map<number, MessageDeletionType>();

  private readonly requestIdentity = computed(() => {
    const entry = this.entry();
    return {
      renderId: entry.renderId,
      left: entry.data.left,
      right: entry.data.right,
      recoverable: entry.data.state === 'SERVER_PENDING',
    };
  }, {
    equal: (a, b) => a.renderId === b.renderId && a.left === b.left &&
      a.right === b.right && a.recoverable === b.recoverable,
  });

  constructor() {
    this.messages.tomb.subscribe((seqs) => this.recordTombs(seqs));
    effect((onCleanup) => {
      const identity = this.requestIdentity();
      const entry = untracked(this.entry);
      const source = this.source;
      const bindingSignal = this.bindingSignal();
      if (!identity.recoverable || bindingSignal.aborted) return;
      const consumer = new MessageSubscription(
        'gap',
        () => source.watchInterval(entry.data),
        (items) => {
          if (bindingSignal.aborted) return;
          const seqs = this.requestTombs;
          this.pending = items.filter((item) => !('seq' in item) || !seqs.has(item.seq));
          this.requestTombs.clear();
          this.state.set('ready');
          this.change.emit({
            kind: 'replace', renderId: entry.renderId, items: this.pending,
          });
        },
        () => {
          this.pending = null;
          this.requestTombs.clear();
          if (bindingSignal.aborted) return;
          this.state.set('failed');
        },
      );
      this.consumer = consumer;
      const unbind = () => {
        consumer.destroy();
        this.consumer = null;
        this.pending = null;
        this.requestTombs.clear();
        this.state.set('idle');
      };
      bindingSignal.addEventListener('abort', unbind, { once: true });
      onCleanup(() => {
        bindingSignal.removeEventListener('abort', unbind);
        unbind();
      });
      untracked(() => {
        this.state.set('loading');
        consumer.mount();
      });
    });
  }

  private recordTombs(seqs: MessageTombs): void {
    if (this.bindingSignal().aborted) return;
    if (this.state() === 'loading') {
      for (const [seq, type] of seqs) this.requestTombs.set(seq, type);
      return;
    }
    if (this.pending === null) return;
    // Consume later tombs against the last filtered payload, never the original page.
    const previous = this.pending;
    const items = previous.filter((item) => !('seq' in item) || !seqs.has(item.seq));
    if (items.length === previous.length && items.every((item, index) => item === previous[index])) return;
    this.pending = items;
    this.change.emit({ kind: 'replace', renderId: this.entry().renderId, items });
  }

  retry(): void {
    if (this.bindingSignal().aborted || this.state() !== 'failed') return;
    this.state.set('loading');
    this.consumer?.retry();
  }
}
