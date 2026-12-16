import { defer, finalize, Observable, Subject, tap } from 'rxjs';

export type ConversationOperationKey = 'alias' | 'pin' | 'mute' | 'block' | 'read';
export interface ConversationOperationEvent {
  readonly id: symbol;
  readonly threadId: number;
  readonly key: ConversationOperationKey;
  readonly nextValue: unknown;
  readonly phase: 'pending' | 'success' | 'failed' | 'cancelled';
}

/** Request events only. Rendered feed versions, not request acknowledgement,
 * end a row's successful-operation glow. No conversation facts are stored here. */
export class ConversationOperationState {
  private readonly events = new Subject<ConversationOperationEvent>();
  readonly events$ = this.events.asObservable();

  track<T extends { code: number }>(
    threadId: number,
    key: ConversationOperationKey,
    nextValue: unknown,
    request: () => Observable<T>,
  ): Observable<T> {
    return defer(() => {
      const operation = { id: Symbol(key), threadId, key, nextValue };
      let settled = false;
      this.events.next({ ...operation, phase: 'pending' });
      return defer(request).pipe(
        tap({
          next: result => {
            settled = true;
            this.events.next({ ...operation, phase: result.code === 0 ? 'success' : 'failed' });
          },
          error: () => {
            settled = true;
            this.events.next({ ...operation, phase: 'failed' });
          },
        }),
        finalize(() => {
          if (!settled) this.events.next({ ...operation, phase: 'cancelled' });
        }),
      );
    });
  }

  destroy(): void { this.events.complete(); }
}
