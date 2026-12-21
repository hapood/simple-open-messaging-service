import { Subject, type Observable, type Subscription } from 'rxjs';
import type { MessageDeletionType } from '../../../../../shared/message-tomb';
import type { MessageTombs } from '../message-cards/message-entry.directive';

export interface TombCommit {
  readonly threadId: number;
  readonly deletions: readonly { readonly seq: number; readonly type: MessageDeletionType }[];
}

/** One eager source-owned subscription, established before any page reads.
 * Entry consumers never own or close this subscription or the shared transport. */
export class SourceTombs {
  private readonly events = new Subject<MessageTombs>();
  readonly changes = this.events.asObservable();
  private subscription?: Subscription;
  private stopped = false;
  private readonly stop = () => this.destroy();

  constructor(
    commits: Observable<TombCommit>,
    private readonly signal: AbortSignal,
    threadId: number,
  ) {
    signal.addEventListener('abort', this.stop, { once: true });
    if (signal.aborted) { this.destroy(); return; }
    this.subscription = commits.subscribe((event) => {
      if (this.stopped || signal.aborted || event.threadId !== threadId) return;
      this.events.next(new Map(event.deletions.map(({ seq, type }) => [seq, type])));
    });
    if (this.stopped) this.subscription.unsubscribe();
  }

  destroy(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.signal.removeEventListener('abort', this.stop);
    this.subscription?.unsubscribe();
    this.events.complete();
  }
}
