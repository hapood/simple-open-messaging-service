import { Observable } from 'rxjs';
import { API_PREFIX } from './constants';

export interface HistoryIntervalPlatform {
  observe(
    bounds: GapInterval,
    signal: AbortSignal,
    userId: number,
  ): Observable<void>;
}

export const browserHistoryInterval: HistoryIntervalPlatform = {
  observe: (bounds, signal) =>
    browserGapInterval(bounds, signal, (interval) => {
      const query = new URLSearchParams({
        threadId: String(interval.threadId),
        left: String(interval.left),
        right: String(interval.right),
      });
      // Same-origin httpOnly session cookie; no renderer credential projection.
      const stream = new EventSource(
        `${API_PREFIX}/message/history-interval?${query}`,
        { withCredentials: true },
      );
      return {
        on: (type, callback) =>
          stream.addEventListener(type, (event) => {
            if (event instanceof MessageEvent && typeof event.data === 'string')
              callback(event.data);
          }),
        onError: (callback) => {
          stream.onerror = callback;
        },
        close: () => stream.close(),
      };
    }),
};

export interface GapInterval {
  readonly threadId: number;
  readonly left: number;
  readonly right: number;
}
export interface IntervalConnection {
  on(type: string, callback: (data: string) => void): void;
  onError(callback: () => void): void;
  close(): void;
}

export function browserGapInterval(
  bounds: GapInterval,
  signal: AbortSignal,
  connect: (bounds: GapInterval) => IntervalConnection,
): Observable<void> {
  return new Observable((sink) => {
    if (signal.aborted) {
      sink.complete();
      return;
    }
    const connection = connect(bounds);
    const abort = () => sink.complete();
    signal.addEventListener('abort', abort, { once: true });
    connection.on('MESSAGE_HISTORY_INTERVAL', (text) => {
      if (signal.aborted || sink.closed) return;
      try {
        const value: unknown = JSON.parse(text);
        if (
          !value ||
          typeof value !== 'object' ||
          !('threadId' in value) ||
          !('left' in value) ||
          !('right' in value) ||
          typeof value.threadId !== 'number' ||
          typeof value.left !== 'number' ||
          typeof value.right !== 'number' ||
          !Number.isSafeInteger(value.left) ||
          !Number.isSafeInteger(value.right) ||
          value.left < 0 ||
          value.left >= value.right
        )
          throw new Error('Invalid history interval notification');
        if (
          value.threadId === bounds.threadId &&
          value.left < bounds.right &&
          bounds.left < value.right
        )
          sink.next();
      } catch (error) {
        sink.error(error);
      }
    });
    connection.on('MESSAGE_HISTORY_INTERVAL_EVICTED', () =>
      sink.error(new Error('History interval evicted')),
    );
    // Close rather than allowing an EventSource to reconnect under another login.
    // Explicit component retry captures a new admitted lifetime.
    connection.onError(() =>
      sink.error(new Error('History interval connection failed')),
    );
    return () => {
      signal.removeEventListener('abort', abort);
      connection.close();
    };
  });
}

export type NativeIntervalEvent =
  | {
      readonly state: 'interval';
      readonly thread_id: number;
      readonly left: number;
      readonly right: number;
    }
  | { readonly state: 'failed'; readonly reason: string };

/** Rust owns the interval socket and login lifetime. Observation never fetches pages. */
export function nativeGapInterval(
  bounds: GapInterval,
  signal: AbortSignal,
  start: (receive: (event: NativeIntervalEvent) => void) => Promise<string>,
  cancel: (id: string) => Promise<unknown>,
): Observable<void> {
  return new Observable((sink) => {
    if (signal.aborted) {
      sink.complete();
      return;
    }
    let id: string | undefined;
    const abort = () => sink.complete();
    signal.addEventListener('abort', abort, { once: true });
    void start((event) => {
      if (sink.closed || signal.aborted) return;
      if (event.state === 'failed') {
        sink.error(new Error(event.reason));
        return;
      }
      if (
        event.thread_id === bounds.threadId &&
        event.left < bounds.right &&
        bounds.left < event.right
      )
        sink.next();
    }).then(
      (registered) => {
        if (sink.closed || signal.aborted)
          void cancel(registered).catch(() => {});
        else id = registered;
      },
      (error: unknown) => {
        if (!sink.closed) sink.error(error);
      },
    );
    return () => {
      signal.removeEventListener('abort', abort);
      if (id !== undefined) void cancel(id).catch(() => {});
    };
  });
}
