import { Observable, type Subscriber } from 'rxjs';
import { API_PREFIX } from './constants';

export interface OriginTarget {
  readonly threadId: number;
  readonly namespaceId: number;
  readonly originSeq: number;
}

export interface HistoryIntervalPlatform {
  /** First matching notification confirms registration; subsequent ones signal changes. */
  observeOrigin(
    target: OriginTarget,
    signal: AbortSignal,
    userId: number,
  ): Observable<void>;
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
      return openStream('history-interval', query);
    }),
  observeOrigin: (target, signal) =>
    browserObservation(
      signal,
      () =>
        openStream(
          'quote-origin',
          new URLSearchParams({
            threadId: String(target.threadId),
            namespaceId: String(target.namespaceId),
            originSeq: String(target.originSeq),
          }),
        ),
      (connection, sink) => {
        connection.on('quote-origin', (text) => {
          if (signal.aborted || sink.closed) return;
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            // Like the native SSE framer, ignore malformed frames.
            return;
          }
          if (
            value &&
            typeof value === 'object' &&
            'threadId' in value &&
            value.threadId === target.threadId &&
            'namespaceId' in value &&
            value.namespaceId === target.namespaceId &&
            'originSeq' in value &&
            value.originSeq === target.originSeq
          )
            sink.next();
        });
      },
    ),
};

function openStream(path: string, query: URLSearchParams): IntervalConnection {
  // Same-origin httpOnly session cookie; no renderer credential projection.
  const stream = new EventSource(`${API_PREFIX}/message/${path}?${query}`, {
    withCredentials: true,
  });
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
}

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
  return browserObservation(
    signal,
    () => connect(bounds),
    (connection, sink) => {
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
    },
  );
}

function browserObservation(
  signal: AbortSignal,
  connect: () => IntervalConnection,
  listen: (connection: IntervalConnection, sink: Subscriber<void>) => void,
): Observable<void> {
  return new Observable<void>((sink) => {
    if (signal.aborted) {
      sink.complete();
      return;
    }
    const connection = connect();
    const abort = () => sink.complete();
    signal.addEventListener('abort', abort, { once: true });
    listen(connection, sink);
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
  | {
      readonly state: 'quoteOrigin';
      readonly thread_id: number;
      readonly namespace_id: number;
      readonly origin_seq: number;
    }
  | { readonly state: 'failed'; readonly reason: string };

/** Rust owns the interval socket and login lifetime. Observation never fetches pages. */
export function nativeGapInterval(
  bounds: GapInterval | OriginTarget,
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
      if (event.thread_id !== bounds.threadId) return;
      if ('originSeq' in bounds) {
        if (
          event.state === 'quoteOrigin' &&
          event.namespace_id === bounds.namespaceId &&
          event.origin_seq === bounds.originSeq
        )
          sink.next();
      } else if (
        event.state === 'interval' &&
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
