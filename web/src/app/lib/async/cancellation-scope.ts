import { firstValueFrom, Observable, takeUntil } from 'rxjs';

/** Unsubscribe owned observable work (including Angular HTTP) on cancellation.
 * The abort reason is an error, never an empty successful response. */
export function firstValueFromAbortable<T>(
  source: Observable<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const aborted = new Observable<never>((subscriber) => {
    const abort = () => subscriber.error(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    return () => signal.removeEventListener('abort', abort);
  });
  return firstValueFrom(source.pipe(takeUntil(aborted)));
}

/** Detach from non-abortable/shared work without cancelling its owner.
 * Both fulfillment and rejection stay observed after this consumer cancels. */
export function awaitAbortable<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void work.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}
