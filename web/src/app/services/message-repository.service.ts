import { historyPageProgress } from '../../../../shared/history-page-progress';
import { Injectable, inject, effect } from '@angular/core';
import { Observable, Subject, firstValueFrom } from 'rxjs';
import { consumeAppSse } from './sse-client';
import { apiPrefix } from './constants';
import { nativeHistoryInterval } from './native-history-interval';
import {
  CancellationScope,
  firstValueFromAbortable,
} from '../lib/async/cancellation-scope';
import { WebdbService } from './webdb.service';
import { WebsocketService } from './websocket.service';
import {
  MsgService,
  type MessageHistoryBackendRequest,
  type MessageQueryCursorData,
} from './message.service';
import { SessionStateService } from './session-state.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { Message, MediaStatus } from './model';
import { isTauri, tauriInvoke } from './runtime';
import { nativeHistoryRequest } from './native-history';
import { historyAnchorRequest, type HistoryAnchor } from './history-anchor';
import type { ThreadAuthor } from '../../../../shared/thread-author';
import {
  evaluateEntrySeam,
  projectBoundedLocalInterval,
  type EntrySeamEvaluation,
  type ProjectedWindowItem,
} from '../lib/chat-box/local-gap-projection';

export interface MessageHistoryTarget {
  namespaceId: number;
  account: string;
  domain: string;
  rev: number;
}

export type NativeMessageHistoryDemand =
  | { kind: 'localLatest'; count: number }
  | {
      kind: 'localAround';
      anchor: number;
      olderCount: number;
      newerCount: number;
    }
  | {
      kind: 'latest';
      count: number;
      target?: MessageHistoryTarget;
    }
  | {
      kind: 'around';
      anchor: number;
      olderCount: number;
      newerCount: number;
      target?: MessageHistoryTarget;
    }
  | {
      kind: 'older';
      before: number;
      count: number;
      target?: MessageHistoryTarget;
    }
  | {
      kind: 'newer';
      after: number;
      count: number;
      target?: MessageHistoryTarget;
    };

export type MessageHistorySourceItem =
  | { kind: 'message'; message: Message }
  | {
      kind: 'serverGap';
      left: number;
      right: number;
      state: 'SERVER_PENDING' | 'SERVER_UNAVAILABLE';
    };

export interface NativeMessageHistoryResult {
  items: MessageHistorySourceItem[];
  hasOlder: boolean;
  hasNewer: boolean;
  failed: boolean;
}

export interface MessageHistoryIntervalPage {
  left: number;
  right: number;
  items: MessageHistorySourceItem[];
}

type HistoryDirection = 'older' | 'newer';

interface DirectionalHistoryWalk {
  items: MessageHistorySourceItem[];
  hasMore: boolean;
}

/**
 * The DB-layer repository for message bodies — the read + realtime half of the strict 3-tier
 * (UI ↔ repositories ↔ backend) for the message domain. It is the ONLY service that issues message
 * READs (`/query-messages`). UI-facing sources ({@link HttpItemSource}) read through here; they never
 * fetch messages themselves.
 *
 * NO writes live here — sending is a direct UI → backend POST (bypasses the DB layer); the sent row
 * lands in IDB through the same pull path as remote messages.
 *
 * **Persistence model:** messages and explicit left-open/right-closed range records are mirrored to the
 * local database. The source-level walker reads classified local intervals, fills only their complement,
 * and commits message/range changes atomically. Writes deduplicate by `[threadId, seq]`. Add-only PER
 * MESSAGE — there is no server-side delete
 * command, so individual messages are never removed; the ONE exception is whole-thread cache GC when a
 * thread leaves the user's roster (see {@link deleteByThread}).
 *
 * A committed unified thread snapshot advances the bounded newer walk and emits {@link liveSignal$}; the
 * mounted source then pulls the body through the canonical message query.
 */

interface ParsedHistoryPage {
  messages: Message[];
  gaps: Array<{
    left: number;
    right: number;
    state: 'SERVER_PENDING' | 'SERVER_UNAVAILABLE';
  }>;
  scannedThrough: number;
  hasMore: boolean;
  resolvedAnchorSeq: number | null | undefined;
}

/**
 * Split one wire page at the boundary. `items` is a chronological `message | gap`
 * union; every later step uses messages and gap intervals, never the union.
 * Returns null when the page is not that union. Request bounds are not checked here.
 */
function parseHistoryPage(value: unknown): ParsedHistoryPage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as {
    items?: unknown;
    scannedThrough?: unknown;
    hasMore?: unknown;
    resolvedAnchorSeq?: unknown;
  };
  const scannedThrough = page.scannedThrough;
  const hasMore = page.hasMore;
  if (!Array.isArray(page.items)) return null;
  if (
    typeof scannedThrough !== 'number' ||
    !Number.isSafeInteger(scannedThrough)
  )
    return null;
  if (typeof hasMore !== 'boolean') return null;
  const messages: Message[] = [];
  const gaps: ParsedHistoryPage['gaps'] = [];
  let previous = 0;
  for (const item of page.items) {
    if (!item || typeof item !== 'object') return null;
    const entry = item as {
      kind?: unknown;
      message?: Message;
      left?: unknown;
      right?: unknown;
      recoverable?: unknown;
    };
    if (entry.kind === 'message') {
      const seq = entry.message?.seq;
      if (
        typeof seq !== 'number' ||
        !Number.isSafeInteger(seq) ||
        seq <= previous
      )
        return null;
      messages.push(entry.message as Message);
      previous = seq;
      continue;
    }
    if (entry.kind !== 'gap') return null;
    const left = entry.left;
    const right = entry.right;
    if (
      typeof left !== 'number' ||
      typeof right !== 'number' ||
      !Number.isSafeInteger(left) ||
      !Number.isSafeInteger(right) ||
      left < previous ||
      right <= left ||
      typeof entry.recoverable !== 'boolean'
    )
      return null;
    gaps.push({
      left,
      right,
      state: entry.recoverable ? 'SERVER_PENDING' : 'SERVER_UNAVAILABLE',
    });
    previous = right;
  }
  return {
    messages,
    gaps,
    scannedThrough,
    hasMore,
    resolvedAnchorSeq: page.resolvedAnchorSeq as number | null | undefined,
  };
}

@Injectable({ providedIn: 'root' })
export class MessageRepository {
  private readonly sessionLifecycle = inject(SessionLifecycleService);
  private readonly webdb = inject(WebdbService);
  private readonly ws = inject(WebsocketService);
  private readonly msg = inject(MsgService);
  private readonly sessionState = inject(SessionStateService);

  /**
   * Fires `{threadId, seq}` after a durable thread content head advances. Each {@link HttpItemSource}
   * filters to its `threadId` and treats it as "newer data exists, go pull".
   * Multiple chatboxes therefore share one cutoff/fill lane but retain independent viewport demands.
   */
  private readonly signal$ = new Subject<{ threadId: number; seq: number }>();
  readonly liveSignal$ = this.signal$.asObservable();
  /** Every authoritative ceiling advance wakes history, including silent HELLO hydration. */
  private readonly historyHeadSignal = new Subject<{
    threadId: number;
    seq: number;
    author?: ThreadAuthor;
  }>();
  readonly historyHead$ = this.historyHeadSignal.asObservable();
  private readonly deletedSignal$ = new Subject<{
    threadId: number;
    deletions: Array<{
      seq: number;
      type: 'USER_RETRACTION' | 'MODERATION_REMOVAL';
    }>;
  }>();
  readonly deletedLive$ = this.deletedSignal$.asObservable();
  private readonly slotsChanged = new Subject<number>();
  readonly slotsChanged$ = this.slotsChanged.asObservable();

  /** Successful transport reconnect. The repository clears the finite HTTP cutoff before waking views. */
  private readonly reconnectSignal = new Subject<void>();
  readonly reconnectSignal$ = this.reconnectSignal.asObservable();

  /**
   * Fires `{threadId, seq}` after a message's mediaStatus changed in IDB (an SSE transition, a
   * mount/reconnect snapshot, or a manual-retry response). The per-thread HttpItemSource
   * filters to its threadId and calls `kernel.updateItemData(seq)` to re-render that one card in place
   * (zero height change — the status overlay/meta slot never alter the cell's measured height).
   */
  private readonly mediaStatusSignal$ = new Subject<{
    threadId: number;
    seq: number;
    status: MediaStatus;
  }>();
  readonly mediaStatusLive$ = this.mediaStatusSignal$.asObservable();

  /** Per-thread highest seq observed (via State Feed or a backend response body). In-memory only —
   *  re-established by the init backend-probe each session. Drives the getNewer cache-hit ceiling test. */
  private readonly maxSeenSeq = new Map<number, number>();
  /** Shared finite upper bound for a newer walk. Reconnect clears it because frames may be missing. */
  private readonly newerTruncateSeq = new Map<number, number>();
  /** Previous admitted account id seen by the session-end effect (null = no session). */
  private prevSessionId: number | null = null;

  /**
   * Native history is a source-level operation. Rust owns the complete SQLite/HTTP/range-reducer walk
   * and returns the final chronological projection in one IPC call; renderer code must not reproduce
   * its recursion with page-level native database commands.
   */
  async queryNativeMessageHistory(
    threadId: number,
    demand: NativeMessageHistoryDemand,
    signal: AbortSignal,
  ): Promise<NativeMessageHistoryResult> {
    const scope = this.sessionLifecycle.capture();
    if (!isTauri())
      throw new Error('native message history requested outside Tauri');
    const userId = this.sessionState.account()?.userId ?? null;
    if (userId === null)
      throw new Error('native message history requested without a session');
    const liveHead = Math.max(
      this.maxSeenSeq.get(threadId) ?? -1,
      this.newerTruncateSeq.get(threadId) ?? -1,
    );
    const result = await nativeHistoryRequest(
      userId,
      threadId,
      demand,
      signal,
      demand.kind !== 'localLatest' &&
        demand.kind !== 'localAround' &&
        liveHead >= 0
        ? liveHead
        : undefined,
    );
    signal.throwIfAborted();
    if (!this.sessionLifecycle.isCurrent(scope))
      throw new Error('account session expired during native history query');
    // Rust publishes messageDbCommitted$ for actual writes. A completed cache read
    // is not a mutation: signalling it here feeds metadata refresh back into the
    // pending newer demand, repeatedly querying an already exhausted tail.
    return result;
  }

  /** Browser equivalent of the native source walker. It owns every IDB read, HTTP fill, transactional
   * reduction, and recursive continuation required by one source demand. */
  async queryBrowserMessageHistory(
    threadId: number,
    demand: NativeMessageHistoryDemand,
    signal?: AbortSignal,
  ): Promise<NativeMessageHistoryResult> {
    if (isTauri())
      throw new Error('browser message history requested inside Tauri');
    const lowerHint = 0;
    const scope = new CancellationScope(
      this.webdb.captureMessageLifetime(),
      signal,
    );
    const lifetime = scope.signal;
    try {
      lifetime.throwIfAborted();
      switch (demand.kind) {
        case 'localAround': {
          if (
            !Number.isSafeInteger(demand.anchor) ||
            demand.anchor < 0 ||
            demand.anchor === Number.MAX_SAFE_INTEGER ||
            ![demand.olderCount, demand.newerCount].every(
              (count) =>
                Number.isSafeInteger(count) && count >= 0 && count <= 200,
            )
          )
            throw new Error('invalid local history window');
          // Use the ordinary range projection, stopping at the first unknown
          // interval in each direction instead of filling it from the server.
          const older = await this.walkBrowserMessageHistory(
            threadId,
            'older',
            demand.anchor + 1,
            demand.olderCount,
            0,
            Number.MAX_SAFE_INTEGER,
            undefined,
            lifetime,
            'cache-only',
          );
          const newer = await this.walkBrowserMessageHistory(
            threadId,
            'newer',
            demand.anchor,
            demand.newerCount,
            0,
            Number.MAX_SAFE_INTEGER,
            undefined,
            lifetime,
            'cache-only',
          );
          return {
            items: [...older.items.reverse(), ...newer.items],
            hasOlder: older.hasMore,
            hasNewer: newer.hasMore,
            failed: false,
          };
        }
        case 'localLatest': {
          if (
            !Number.isSafeInteger(demand.count) ||
            demand.count < 1 ||
            demand.count > 200
          )
            throw new Error('local history count is outside 1..200');
          const messages = await this.webdb.queryCachedMessages(
            threadId,
            'desc',
            demand.count,
            Number.MAX_SAFE_INTEGER,
          );
          lifetime.throwIfAborted();
          return {
            items: messages
              .reverse()
              .map((message) => ({ kind: 'message', message })),
            // Local absence is not evidence of server exhaustion.
            hasOlder: true,
            hasNewer: true,
            failed: false,
          };
        }
        case 'latest': {
          const [lower, upper] = await this.initialMessageBounds(
            threadId,
            lowerHint,
            lifetime,
          );
          const page = await this.walkBrowserMessageHistory(
            threadId,
            'older',
            upper + 1,
            demand.count,
            lower,
            upper,
            upper,
            lifetime,
          );
          return {
            items: page.items.reverse(),
            hasOlder: page.hasMore,
            hasNewer: false,
            failed: false,
          };
        }
        case 'around': {
          const [lower, upper] = await this.initialMessageBounds(
            threadId,
            lowerHint,
            lifetime,
          );
          const older = await this.walkBrowserMessageHistory(
            threadId,
            'older',
            demand.anchor + 1,
            demand.olderCount,
            lower,
            upper,
            upper,
            lifetime,
          );
          const newer = await this.walkBrowserMessageHistory(
            threadId,
            'newer',
            demand.anchor,
            demand.newerCount,
            lower,
            upper,
            upper,
            lifetime,
          );
          return {
            items: [...older.items.reverse(), ...newer.items],
            hasOlder: older.hasMore,
            hasNewer: newer.hasMore,
            failed: false,
          };
        }
        case 'older': {
          const knownNewest = await this.webdb.getMessageHead(threadId);
          const upper = Math.max(
            lowerHint,
            knownNewest ?? 0,
            this.maxSeenSeq.get(threadId) ?? 0,
            demand.before - 1,
          );
          const page = await this.walkBrowserMessageHistory(
            threadId,
            'older',
            demand.before,
            demand.count,
            lowerHint,
            upper,
            knownNewest,
            lifetime,
          );
          return {
            items: page.items.reverse(),
            hasOlder: page.hasMore,
            hasNewer: demand.before <= upper,
            failed: false,
          };
        }
        case 'newer': {
          let lower = lowerHint;
          const persistedHead = await this.webdb.getMessageHead(threadId);
          const liveHead = Math.max(
            this.maxSeenSeq.get(threadId) ?? -1,
            this.newerTruncateSeq.get(threadId) ?? -1,
          );
          let upper = Math.max(persistedHead ?? -1, liveHead);
          if (upper < 0) {
            const bounds = await this.bootstrapMessageBounds(
              threadId,
              lifetime,
            );
            lower = Math.max(lower, bounds[0]);
            upper = bounds[1];
          }
          const page = await this.walkBrowserMessageHistory(
            threadId,
            'newer',
            demand.after,
            demand.count,
            lower,
            upper,
            upper,
            lifetime,
          );
          return {
            items: page.items,
            hasOlder: demand.after > lower,
            hasNewer: page.hasMore,
            failed: false,
          };
        }
      }
    } catch {
      lifetime.throwIfAborted();
      return { items: [], hasOlder: true, hasNewer: true, failed: true };
    } finally {
      scope.dispose();
    }
  }

  /** Unified local-only bounded interval projection (Tauri SQLite or Browser IndexedDB). */
  async projectLocalInterval(
    threadId: number,
    left: number,
    right: number,
    signal?: AbortSignal,
  ): Promise<ProjectedWindowItem<Message>[]> {
    if (isTauri()) {
      const userId = this.sessionState.account()?.userId ?? null;
      if (userId === null) throw new Error('missing session user id');
      signal?.throwIfAborted();
      const result = await tauriInvoke<ProjectedWindowItem<Message>[]>(
        'native_project_local_interval',
        { userId, threadId, left, right },
      );
      signal?.throwIfAborted();
      return result;
    }
    return this.projectBrowserLocalInterval(threadId, left, right, signal);
  }

  /** Strictly local-only bounded interval projection. Never performs HTTP or bootstraps bounds. */
  async projectBrowserLocalInterval(
    threadId: number,
    left: number,
    right: number,
    signal?: AbortSignal,
  ): Promise<ProjectedWindowItem<Message>[]> {
    if (isTauri())
      throw new Error('browser message history requested inside Tauri');
    if (
      !Number.isSafeInteger(left) ||
      !Number.isSafeInteger(right) ||
      left < 0 ||
      right <= left ||
      right - left > 500
    )
      throw new Error('invalid local projection bounds');
    const scope = new CancellationScope(
      this.webdb.captureMessageLifetime(),
      signal,
    );
    try {
      scope.signal.throwIfAborted();
      const [ranges, cached] = await Promise.all([
        this.webdb.getMessageRanges(threadId),
        this.webdb.queryCachedMessages(threadId, 'asc', right - left, left),
      ]);
      scope.signal.throwIfAborted();
      const messages = cached.filter((m) => m.seq > left && m.seq <= right);
      return projectBoundedLocalInterval({ left, right, ranges, messages });
    } finally {
      scope.dispose();
    }
  }

  /** Unified local-only entry seam readiness check (Tauri SQLite or Browser IndexedDB). */
  async evaluateEntrySeam(
    threadId: number,
    readSeq: number,
    knownEndSeq: number | null,
    signal?: AbortSignal,
  ): Promise<EntrySeamEvaluation> {
    if (isTauri()) {
      const userId = this.sessionState.account()?.userId ?? null;
      if (userId === null) throw new Error('missing session user id');
      signal?.throwIfAborted();
      const result = await tauriInvoke<EntrySeamEvaluation>(
        'native_evaluate_entry_seam',
        { userId, threadId, readSeq, knownEndSeq },
      );
      signal?.throwIfAborted();
      return result;
    }
    return this.evaluateBrowserEntrySeam(
      threadId,
      readSeq,
      knownEndSeq,
      signal,
    );
  }

  /** Strictly local-only entry seam readiness check against persisted coverage ranges. */
  async evaluateBrowserEntrySeam(
    threadId: number,
    readSeq: number,
    knownEndSeq: number | null,
    signal?: AbortSignal,
  ): Promise<EntrySeamEvaluation> {
    if (isTauri())
      throw new Error('browser message history requested inside Tauri');
    if (!Number.isSafeInteger(readSeq) || readSeq < 0)
      throw new Error('invalid entry read coordinate');
    const scope = new CancellationScope(
      this.webdb.captureMessageLifetime(),
      signal,
    );
    try {
      scope.signal.throwIfAborted();
      const ranges = await this.webdb.getMessageRanges(threadId);
      scope.signal.throwIfAborted();
      return evaluateEntrySeam({ readSeq, knownEndSeq, ranges });
    } finally {
      scope.dispose();
    }
  }

  /** Mount-scoped interval observation. Notifications carry coordinates, never bodies.
   * This deliberately bypasses the ordinary walker: SERVER_PENDING is exactly
   * the coverage that a committed server interval notification must refresh. */
  watchHistoryInterval(
    threadId: number,
    left: number,
    right: number,
    direction: HistoryDirection = 'older',
  ): Observable<MessageHistoryIntervalPage> {
    return new Observable((subscriber) => {
      if (
        ![threadId, left, right].every(Number.isSafeInteger) ||
        threadId <= 0 ||
        left < 0 ||
        right <= left ||
        right >= Number.MAX_SAFE_INTEGER
      ) {
        subscriber.error(new Error('invalid history interval'));
        return;
      }
      const session = this.sessionLifecycle.capture();
      const scope = new CancellationScope(
        session.signal,
        this.webdb.captureMessageLifetime(),
      );
      const signal = scope.signal;
      const stop = () => subscriber.complete();
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) {
        subscriber.complete();
        scope.dispose();
        return;
      }
      if (isTauri()) {
        const userId = this.sessionState.account()?.userId ?? null;
        if (userId === null) {
          scope.cancel();
          return;
        }
        const native = nativeHistoryInterval(
          userId,
          threadId,
          left,
          right,
          direction,
        ).subscribe({
          next: (page) => {
            if (!signal.aborted && this.sessionLifecycle.isCurrent(session))
              subscriber.next(page);
          },
          error: (error) => subscriber.error(error),
          complete: () => subscriber.complete(),
        });
        return () => {
          native.unsubscribe();
          scope.cancel();
        };
      }
      let pending: { left: number; right: number } | undefined;
      const markDirty = (interval: { left: number; right: number }) => {
        pending = pending
          ? {
              left: Math.min(interval.left, pending.left),
              right: Math.max(interval.right, pending.right),
            }
          : interval;
      };
      let running = false;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const pump = async () => {
        if (running || signal.aborted) return;
        clearTimeout(retry);
        running = true;
        try {
          while (pending && !signal.aborted) {
            const interval = pending;
            pending = undefined;
            try {
              const page = await this.refreshBrowserHistoryInterval(
                threadId,
                interval,
                direction,
                signal,
              );
              signal.throwIfAborted();
              this.sessionLifecycle.assertCurrent(session);
              if (page) subscriber.next(page);
            } catch (error) {
              if (signal.aborted) return;
              // A failed read remains dirty; the next notification or reconnect
              // retries it, rather than recursively draining ordinary history.
              markDirty(interval);
              retry = setTimeout(() => {
                void pump();
              }, 1000);
              return;
            }
          }
        } finally {
          running = false;
        }
      };
      let evicted = false;
      const connect = async () => {
        try {
          await consumeAppSse(
            `${apiPrefix()}/message/history-interval?threadId=${threadId}&left=${left}&right=${right}`,
            {
              signal,
              onResponse: (response) => {
                if ([401, 403, 404].includes(response.status))
                  subscriber.error(
                    new Error('history interval authorization ended'),
                  );
              },
              onFrame: (frame) => {
                if (signal.aborted) return;
                if (frame.event === 'MESSAGE_HISTORY_INTERVAL_EVICTED') {
                  evicted = true;
                  subscriber.error(
                    new Error('history interval subscription evicted'),
                  );
                  return;
                }
                if (frame.event !== 'MESSAGE_HISTORY_INTERVAL' || !frame.data)
                  return;
                const data = JSON.parse(frame.data) as {
                  threadId: number;
                  left: number;
                  right: number;
                };
                if (
                  data.threadId !== threadId ||
                  !Number.isSafeInteger(data.left) ||
                  !Number.isSafeInteger(data.right)
                )
                  return;
                const clipped = {
                  left: Math.max(left, data.left),
                  right: Math.min(right, data.right),
                };
                if (clipped.left >= clipped.right) return;
                pending = pending
                  ? {
                      left: Math.min(pending.left, clipped.left),
                      right: Math.max(pending.right, clipped.right),
                    }
                  : clipped;
                void pump();
              },
            },
          );
        } catch {
          // The mount, not a process-global reconnect lane, owns this stream.
        }
        if (!signal.aborted && !evicted)
          streamRetry = setTimeout(() => {
            void connect();
          }, 1000);
      };
      let streamRetry: ReturnType<typeof setTimeout> | undefined;
      if (!signal.aborted) void connect();
      else subscriber.complete();
      return () => {
        clearTimeout(retry);
        clearTimeout(streamRetry);
        signal.removeEventListener('abort', stop);
        scope.cancel();
      };
    });
  }

  private async refreshBrowserHistoryInterval(
    threadId: number,
    interval: { left: number; right: number },
    direction: HistoryDirection,
    signal: AbortSignal,
  ): Promise<MessageHistoryIntervalPage | null> {
    const request: MessageHistoryBackendRequest =
      direction === 'newer'
        ? {
            threadId,
            after: interval.left,
            through: interval.right,
            take: 50,
          }
        : {
            threadId,
            before: interval.right + 1,
            through: interval.left + 1,
            take: 50,
          };
    const response = await firstValueFromAbortable(
      this.msg.queryMessageHistoryPage(request),
      signal,
    );
    signal.throwIfAborted();
    if (response.code === 30006) return null;
    const page = response.code === 0 ? parseHistoryPage(response.data) : null;
    if (!page) throw new Error('history interval query failed');
    const { messages, gaps: wireGaps } = page;
    const { scan, reported } = historyPageProgress({
      direction,
      cursor: direction === 'newer' ? interval.left : interval.right + 1,
      through: direction === 'newer' ? interval.right : interval.left + 1,
      scannedThrough: page.scannedThrough,
      hasMore: page.hasMore,
      lower: interval.left,
      upper: interval.right,
    });
    if (
      scan.left < interval.left ||
      scan.right > interval.right ||
      messages.length > 50 ||
      messages.some(
        (message) =>
          message.threadId !== threadId ||
          message.seq <= reported.left ||
          message.seq > reported.right,
      )
    )
      throw new Error('history interval response escaped its bounds');
    const gaps = wireGaps.map((gap) => {
      if (gap.left < reported.left || gap.right > reported.right)
        throw new Error('invalid history interval gap');
      return gap;
    });
    const committed = await this.webdb.commitBrowserMessagePage(
      {
        threadId,
        scan,
        messages,
        gaps,
      },
      signal,
    );
    signal.throwIfAborted();
    this.slotsChanged.next(threadId);
    const remainingGaps = committed.ranges
      .filter(
        (range) =>
          range.state !== 'LOCAL_COVERED' &&
          range.right > scan.left &&
          range.left < scan.right,
      )
      .map((range) => ({
        left: Math.max(scan.left, range.left),
        right: Math.min(scan.right, range.right),
        state: range.state as 'SERVER_PENDING' | 'SERVER_UNAVAILABLE',
      }));
    return {
      ...scan,
      items: this.projectCommittedHistoryPage(
        'newer',
        scan,
        committed.messages,
        remainingGaps,
      ),
    };
  }

  private async initialMessageBounds(
    threadId: number,
    lowerHint: number,
    lifetime: AbortSignal,
  ): Promise<[number, number]> {
    const persistedHead = await this.webdb.getMessageHead(threadId);
    lifetime.throwIfAborted();
    const liveHead = Math.max(
      this.maxSeenSeq.get(threadId) ?? -1,
      this.newerTruncateSeq.get(threadId) ?? -1,
    );
    const knownHead = Math.max(persistedHead ?? -1, liveHead);
    return knownHead >= 0
      ? [lowerHint, knownHead]
      : this.bootstrapMessageBounds(threadId, lifetime);
  }

  private async bootstrapMessageBounds(
    threadId: number,
    lifetime: AbortSignal,
  ): Promise<[number, number]> {
    const response = await firstValueFromAbortable(
      this.msg.queryMessageHistoryPage({ threadId }),
      lifetime,
    );
    lifetime.throwIfAborted();
    if (response.code !== 30006 || !this.isHistoryCursor(response.data))
      throw new Error('message bootstrap did not return cursor bounds');
    if (
      response.data.resumeAfter < 0 ||
      response.data.resumeBefore <= response.data.resumeAfter
    )
      throw new Error('message bootstrap returned invalid cursor bounds');
    return [response.data.resumeAfter, response.data.resumeBefore - 1];
  }

  private async walkBrowserMessageHistory(
    threadId: number,
    direction: HistoryDirection,
    initialCursor: number,
    count: number,
    initialLower: number,
    initialUpper: number,
    knownNewestSeq: number | undefined,
    lifetime: AbortSignal,
    mode: 'cache-only' | 'fill' = 'fill',
  ): Promise<DirectionalHistoryWalk> {
    lifetime.throwIfAborted();
    if (!Number.isSafeInteger(count) || count < 0 || count > 200)
      throw new Error('message history item count is outside 0..200');
    let cursor = initialCursor;
    const lower = initialLower;
    const upper = initialUpper;
    const ownershipSeam = cursor;
    let ranges = await this.webdb.getMessageRanges(threadId);
    const items: MessageHistorySourceItem[] = [];
    let remaining = count;

    for (let step = 0; step < 1024; step++) {
      lifetime.throwIfAborted();
      const atBoundary =
        direction === 'older' ? cursor <= lower + 1 : cursor >= upper;
      if (atBoundary || remaining === 0) return { items, hasMore: !atBoundary };

      const coordinate = direction === 'older' ? cursor - 1 : cursor + 1;
      const range = ranges.find(
        (candidate) =>
          coordinate > candidate.left && coordinate <= candidate.right,
      );
      if (range) {
        if (range.state === 'LOCAL_COVERED') {
          const boundary = direction === 'older' ? range.left : range.right;
          const cached = await this.queryBrowserMessages(
            threadId,
            direction,
            cursor,
            boundary,
            remaining,
          );
          lifetime.throwIfAborted();
          for (const message of cached) {
            cursor = message.seq;
            items.push({ kind: 'message', message });
            remaining--;
            if (remaining === 0)
              return {
                items,
                hasMore:
                  direction === 'older' ? cursor > lower + 1 : cursor < upper,
              };
          }
          cursor = direction === 'older' ? range.left + 1 : range.right;
          continue;
        }

        const ownsGap =
          direction === 'older'
            ? range.right < ownershipSeam
            : range.right > ownershipSeam;
        if (ownsGap) {
          items.push({
            kind: 'serverGap',
            left: range.left,
            right: range.right,
            state: range.state,
          });
          remaining--;
        }
        cursor = direction === 'older' ? range.left + 1 : range.right;
        continue;
      }

      // Unknown cache coverage is an open edge, not a server boundary.
      if (mode === 'cache-only') return { items, hasMore: true };

      const optimisticBoundary = direction === 'older' ? lower : upper;
      const optimistic = await this.queryBrowserMessages(
        threadId,
        direction,
        cursor,
        optimisticBoundary,
        remaining,
      );
      lifetime.throwIfAborted();
      const provisional =
        optimistic.length === remaining
          ? (optimistic.at(-1)?.seq ?? optimisticBoundary)
          : optimisticBoundary;
      const intersecting = ranges.filter((candidate) =>
        direction === 'older'
          ? candidate.left < cursor - 1 && candidate.right > provisional
          : candidate.right > cursor && candidate.left < provisional,
      );
      const classifiedBoundary =
        direction === 'older'
          ? intersecting.sort((a, b) => b.right - a.right)[0]?.right
          : intersecting.sort((a, b) => a.left - b.left)[0]?.left;
      const through =
        classifiedBoundary === undefined
          ? direction === 'older'
            ? Math.max(lower + 1, provisional)
            : provisional
          : direction === 'older'
            ? classifiedBoundary + 1
            : classifiedBoundary;
      if (
        (direction === 'older' && through >= cursor) ||
        (direction === 'newer' && through <= cursor)
      )
        throw new Error('browser history walker made no coordinate progress');

      const request: MessageHistoryBackendRequest = {
        threadId,
        take: Math.min(remaining, 50),
        through,
        ...(direction === 'older' ? { before: cursor } : { after: cursor }),
      };
      const response = await firstValueFromAbortable(
        this.msg.queryMessageHistoryPage(request),
        lifetime,
      );
      lifetime.throwIfAborted();
      if (response.code === 30006 && this.isHistoryCursor(response.data)) {
        if (
          response.data.resumeAfter < 0 ||
          response.data.resumeBefore <= response.data.resumeAfter
        )
          throw new Error('message query returned invalid recovery bounds');
        throw new Error(
          'message history request is outside the authorized coordinate space',
        );
      }
      const page = response.code === 0 ? parseHistoryPage(response.data) : null;
      if (!page) throw new Error('message history page request failed');
      const progress = historyPageProgress({
        direction,
        cursor,
        through,
        scannedThrough: page.scannedThrough,
        hasMore: page.hasMore,
        lower,
        upper,
      });
      const { scan, reported } = progress;
      const { messages, gaps } = page;
      if (
        messages.some(
          (message) =>
            message.seq <= reported.left || message.seq > reported.right,
        ) ||
        gaps.some(
          (gap) => gap.left < reported.left || gap.right > reported.right,
        )
      )
        throw new Error('history page items escaped the reported scan');
      const committed = await this.webdb.commitBrowserMessagePage(
        {
          threadId,
          scan,
          messages,
          gaps,
          knownNewestSeq,
        },
        lifetime,
      );
      ranges = committed.ranges;
      this.slotsChanged.next(threadId);
      lifetime.throwIfAborted();
      const direct = this.projectCommittedHistoryPage(
        direction,
        scan,
        committed.messages,
        gaps,
      );
      const truncated = direct.length > remaining;
      items.push(...direct.slice(0, remaining));
      // One remote page completes this demand, including sparse/tomb-only pages.
      // Local truncation leaves committed items for the next demand; it is not
      // evidence that the remote request itself has more pages.
      return { items, hasMore: truncated || progress.hasMore };
    }
    throw new Error('browser history walker exceeded its progress limit');
  }

  private async queryBrowserMessages(
    threadId: number,
    direction: HistoryDirection,
    cursor: number,
    boundary: number,
    take: number,
  ): Promise<Message[]> {
    const messages = await this.webdb.queryCachedMessages(
      threadId,
      direction === 'older' ? 'desc' : 'asc',
      take,
      cursor,
    );
    return messages.filter((message) =>
      direction === 'older'
        ? message.seq > boundary && message.seq < cursor
        : message.seq > cursor && message.seq <= boundary,
    );
  }

  private projectCommittedHistoryPage(
    direction: HistoryDirection,
    scan: { left: number; right: number },
    messages: Message[],
    gaps: Array<{
      left: number;
      right: number;
      state: 'SERVER_PENDING' | 'SERVER_UNAVAILABLE';
    }>,
  ): MessageHistorySourceItem[] {
    const positioned: Array<{
      coordinate: number;
      item: MessageHistorySourceItem;
    }> = messages.map((message) => ({
      coordinate: message.seq,
      item: { kind: 'message', message },
    }));
    for (const gap of gaps) {
      if (gap.right > scan.left && gap.right <= scan.right)
        positioned.push({
          coordinate: gap.right,
          item: { kind: 'serverGap', ...gap },
        });
    }
    positioned.sort((a, b) =>
      direction === 'older'
        ? b.coordinate - a.coordinate
        : a.coordinate - b.coordinate,
    );
    return positioned.map(({ item }) => item);
  }

  private isHistoryCursor(value: unknown): value is MessageQueryCursorData {
    if (!value || typeof value !== 'object') return false;
    const cursor = value as Partial<MessageQueryCursorData>;
    return (
      Number.isSafeInteger(cursor.resumeAfter) &&
      Number.isSafeInteger(cursor.resumeBefore)
    );
  }

  constructor() {
    this.webdb.messageDbCommitted$.subscribe(({ threadId }) =>
      this.slotsChanged.next(threadId),
    );
    this.ws.reconnect$.subscribe(() => {
      this.newerTruncateSeq.clear();
      this.reconnectSignal.next();
    });

    // The database worker commits tombstone pages and reports them here; project
    // them into mounted sources the same way the old main-thread drain did.
    this.webdb.tombstoneCommitted$.subscribe(({ threadId, deletions }) => {
      this.slotsChanged.next(threadId);
      if (deletions.length) this.deletedSignal$.next({ threadId, deletions });
    });

    // Session-end reset: maxSeenSeq is documented "in-memory only — re-established by the init
    // backend-probe each session", so it must not survive an account switch (a stale ceiling from the
    // previous user could make getNewer falsely report the cache reached its ceiling). The IDB messages
    // store is per-user and wiped by WebdbService; this clears the in-memory ceiling. Driven by the same
    // admitted account signal the other session-scoped caches watch.
    effect(() => {
      const id = this.sessionState.account()?.userId ?? null;
      if (id === this.prevSessionId) return;
      this.prevSessionId = id;
      if (id === null) this.reset();
    });
  }

  /** Drop in-memory session state (logout / account switch). IDB is wiped per-user by WebdbService. */
  private reset(): void {
    this.maxSeenSeq.clear();
    this.newerTruncateSeq.clear();
  }

  newestKnownSeq(threadId: number): number {
    return this.maxSeenSeq.get(threadId) ?? 0;
  }

  /** Reconcile conversation metadata/live init state into the shared per-thread ceiling. */
  retainNewestSeq(threadId: number, seq: number): void {
    if (Number.isSafeInteger(seq) && seq >= 0)
      this.advanceCeiling(threadId, seq, false);
  }

  /** Apply a committed client State Feed content head and optionally wake mounted message sources. */
  applyThreadContentHead(
    threadId: number,
    messageEndSeq: number,
    emitLiveSignal: boolean,
    author?: ThreadAuthor,
  ): void {
    if (
      !Number.isSafeInteger(threadId) ||
      threadId <= 0 ||
      !Number.isSafeInteger(messageEndSeq) ||
      messageEndSeq < 0
    )
      return;
    if (!this.advanceCeiling(threadId, messageEndSeq, true, author)) return;
    if (emitLiveSignal) this.signal$.next({ threadId, seq: messageEndSeq });
  }

  /** Purge all cached history state for a thread when it leaves the user's roster. */
  async deleteByThread(threadId: number): Promise<void> {
    this.maxSeenSeq.delete(threadId);
    this.newerTruncateSeq.delete(threadId);
    try {
      await this.webdb.deleteMessagesByThread(threadId);
    } catch {
      /* local cache is best-effort */
    }
  }
  /** Advance the per-thread seq ceiling (drives the getNewer cache-hit test) if `seq` is newer. */
  private advanceCeiling(
    threadId: number,
    seq: number,
    persist = true,
    author?: ThreadAuthor,
  ): boolean {
    const truncateSeq = this.newerTruncateSeq.get(threadId) ?? -1;
    if (seq > truncateSeq) this.newerTruncateSeq.set(threadId, seq);
    const cur = this.maxSeenSeq.get(threadId) ?? -1;
    if (seq <= cur) return false;
    this.maxSeenSeq.set(threadId, seq);
    if (persist) void this.webdb.putMessageHead(threadId, seq);
    this.historyHeadSignal.next({
      threadId,
      seq,
      ...(author ? { author } : {}),
    });
    return true;
  }

  /** Resolve a navigation selector without adding it to any history scan's coverage. */
  async resolveHistoryAnchor(
    threadId: number,
    anchor: HistoryAnchor,
    signal?: AbortSignal,
  ): Promise<number | null> {
    signal?.throwIfAborted();
    const scope = this.sessionLifecycle.capture();
    const request = this.msg.queryMessageHistoryPage({
      threadId,
      take: 1,
      ...historyAnchorRequest(anchor),
    });
    const response = await (signal
      ? firstValueFromAbortable(request, signal)
      : firstValueFrom(request));
    signal?.throwIfAborted();
    const page = response.code === 0 ? parseHistoryPage(response.data) : null;
    if (!page) throw new Error('history anchor resolution failed');
    if (!this.sessionLifecycle.isCurrent(scope))
      throw new Error('account session expired during anchor resolution');
    const seq = page.resolvedAnchorSeq;
    if (seq === null) return null;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1)
      throw new Error('history anchor returned an invalid local sequence');
    if (page.messages.some((row) => row.threadId !== threadId))
      throw new Error('history anchor returned a different thread');
    // These slots are opportunistic cache entries, not a directional scan. In
    // particular, never pass them to reduceMessageRanges or advance messageHead.
    await this.webdb.putCachedMessages(page.messages);
    if (!this.sessionLifecycle.isCurrent(scope))
      throw new Error('account session expired during anchor commit');
    this.slotsChanged.next(threadId);
    signal?.throwIfAborted();
    return seq;
  }

  getMessageByOrigin(threadId: number, namespaceId: number, originSeq: number) {
    return this.webdb.getMessageByOrigin(threadId, namespaceId, originSeq);
  }

  async getMessageDeletions(
    threadId: number,
    seqs: number[],
  ): Promise<
    Array<{
      seq: number;
      type: import('../../../../shared/message-tomb').MessageDeletionType;
    }>
  > {
    const scope = this.sessionLifecycle.capture();
    const facts = await this.webdb.getMessageDeletions(threadId, seqs);
    this.sessionLifecycle.assertCurrent(scope);
    return facts;
  }

  /** Read one cached message by its composite key [threadId, seq] (best-effort; undefined when IDB is
   *  unavailable or the message was never cached). */
  private async getOne(
    threadId: number,
    seq: number,
  ): Promise<Message | undefined> {
    try {
      return await this.webdb.getMessage(threadId, seq);
    } catch {
      return undefined;
    }
  }

  /** Persist one authoritative media status, then wake mounted consumers. */
  async setMediaStatus(
    threadId: number,
    seq: number,
    status: MediaStatus,
  ): Promise<boolean> {
    if (!(await this.webdb.setMessageMediaStatus(threadId, seq, status)))
      return false;
    this.slotsChanged.next(threadId);
    this.mediaStatusSignal$.next({ threadId, seq, status });
    return true;
  }
}
