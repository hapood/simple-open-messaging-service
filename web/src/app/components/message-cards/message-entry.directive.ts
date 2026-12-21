import { Directive, effect, input, output } from '@angular/core';
import { fromEvent, takeUntil, type Observable } from 'rxjs';
import type { MessageDeletionType } from '../../../../../shared/message-tomb';

/** One committed batch, not a second durable tomb cache. */
export type MessageTombs = ReadonlyMap<number, MessageDeletionType>;

/** Subscription lifetime only. The owning component handles data and resource cleanup. */
@Directive({
  selector: '[appMessageEntry]',
  standalone: true,
})
export class MessageEntryDirective {
  readonly tombs = input.required<Observable<MessageTombs>>();
  readonly bindingSignal = input.required<AbortSignal>();
  readonly tomb = output<MessageTombs>();

  constructor() {
    effect((onCleanup) => {
      const tombs = this.tombs();
      const binding = this.bindingSignal();
      if (binding.aborted) return;
      const subscription = tombs.pipe(takeUntil(fromEvent(binding, 'abort')))
        .subscribe((seqs) => {
          // A new binding can reuse the same thread id or mounted directive before
          // effect cleanup runs. Reject its predecessor's emissions immediately.
          if (!binding.aborted && this.bindingSignal() === binding && this.tombs() === tombs)
            this.tomb.emit(seqs);
        });
      onCleanup(() => subscription.unsubscribe());
    });
  }
}
