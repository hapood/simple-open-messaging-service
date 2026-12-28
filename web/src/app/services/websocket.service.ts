import {
  Injectable,
  signal,
  OnDestroy,
  isDevMode,
  inject,
} from '@angular/core';
import { SessionLifecycleService, type SessionWorkScope } from './session-lifecycle.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject, Subject } from 'rxjs';
import { SessionStateService } from './session-state.service';
import { NativeCommitEventsService } from './native-commit-events.service';
import { REALTIME_TRANSPORT_FACTORY } from './realtime-transport.provider';
import {
  RealtimeTransport,
  type ConnectionState,
  type RealtimeCallbacks,
  type StandardMessage,
} from './realtime-transport';
import { isFullConsoleLoggingEnabled } from './log-buffer';

// Re-exported for downstream consumers (HttpItemSource, ConnectionBanner, …) that
// already import these from here — the canonical home is now realtime-transport.ts.
export type { StandardMessage, ConnectionState } from './realtime-transport';

/** Dev-build-only diagnostic gate for the [sse] receive trace below. */

/**
 * Realtime downlink facade — the single public surface every consumer already depends on
 * (`eventSubject`, `reconnect$`, `state`, `connect()`, `disconnect()`, `retryNow()`). The actual
 * transport is a pluggable {@link RealtimeTransport} created by the injected platform composition
 * for each login work scope.
 *
 * The facade owns the public subjects/signal and reports FORCE_LOGOUT to session orchestration; the transport
 * is a pure producer that pushes into them via a {@link RealtimeCallbacks}. All transports speak the same
 * callbacks contract, so downstream consumers are identical across platforms. This class owns callback
 * fencing and transport lifecycle, not platform selection.
 */
@Injectable({
  providedIn: 'root',
})
export class WebsocketService implements OnDestroy {
  readonly eventSubject = new Subject<StandardMessage>();
  /** Reconnect-success pulse: http-item-source subscribes and backfills messages missed during the
   *  disconnect via the newestMsgId cursor. */
  readonly reconnect$ = new Subject<void>();
  /** True only after the current shared /events connection has delivered its HELLO handshake. */
  readonly helloReady$ = new BehaviorSubject(false);
  /** Monotonic HELLO generation used by request coordinators to retry work whose terminal SSE
   * event may have been lost with a previous connection. */
  readonly helloGeneration$ = new BehaviorSubject(0);
  /** Connection state for the shell's connection-lost banner. See {@link ConnectionState}. */
  readonly state = signal<ConnectionState>('closed');
  /** Milliseconds remaining until the next reconnect attempt, or null when not in a scheduled backoff.
   *  Driven by the transports' one-shot {@link RealtimeCallbacks.onReconnectIn} deadline (each transport emits a
   *  single scheduled delay when it enters backoff); this facade owns the live countdown clock and
   *  decrements this signal on a 250ms ticker. The ConnectionBanner reads it to render "reconnecting in Ns".
   *  Cleared on any state that leaves `reconnecting` (see the callbacks's `onState` wiring). */
  readonly reconnectIn = signal<number | null>(null);

  private binding?: { scope: SessionWorkScope; transport: RealtimeTransport };
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly sessionState = inject(SessionStateService);
  private readonly nativeCommits = inject(NativeCommitEventsService);
  private readonly transportFactory = inject(REALTIME_TRANSPORT_FACTORY);
  private readonly forcedLogout = new Subject<string | undefined>();
  readonly forcedLogout$ = this.forcedLogout.asObservable();
  private readonly callbacks: RealtimeCallbacks;
  /** Wall-clock deadline (Unix milliseconds) of the current backoff sleep; 0 when none scheduled. */
  private reconnectDeadline = 0;
  /** The 250ms countdown ticker; undefined when not ticking. */
  private reconnectTicker?: ReturnType<typeof setInterval>;

  constructor() {
    // The callbacks funnels every transport's outputs onto this facade's single subjects/signal (+ the dev
    // trace + the FORCE_LOGOUT notification).
    this.callbacks = {
      onEvent: (m) => {
        // Dev-only: trace every realtime business event, so signal reception is visible under `ng serve`.
        // Gated by isDevMode() → stripped in prod AOT.
        if (isDevMode()) console.log('[sse] recv', m.event, m.data);
        if (m.event === 'HELLO') {
          this.helloReady$.next(true);
          this.helloGeneration$.next(this.helloGeneration$.value + 1);
        }
        this.nativeCommits.publish(m);
        this.eventSubject.next(m);
      },
      onState: (s) => {
        if (isFullConsoleLoggingEnabled())
          console.info('[sse] realtime state →', s);
        this.state.set(s);
        if (s !== 'open') this.helloReady$.next(false);
        // Leaving the backoff state — drop any live countdown. (Entering `reconnecting` does NOT set a
        // countdown; the transport emits the deadline separately via onReconnectIn.)
        if (s !== 'reconnecting') this.clearReconnectIn();
      },
      onReconnect: () => this.reconnect$.next(),
      onForceLogout: (reason?: string) => this.onForceLogout(reason),
      onReconnectIn: (ms) => this.onReconnectIn(ms),
    };
    this.lifecycle.invalidated$.pipe(takeUntilDestroyed()).subscribe(() => this.disconnect());
  }

  /** Admission can publish a UUID without replacing the transition's cancellation signal. */
  public connect(): void {
    const scope = this.lifecycle.capture();
    if (!scope.sessionId || !this.sessionState.isLoggedIn() || !this.lifecycle.isCurrent(scope)) return;
    if (this.binding?.scope === scope) return this.binding.transport.start();
    if (this.binding) this.disconnect();
    const guard = <A extends unknown[]>(callback: (...args: A) => void) =>
      (...args: A) => {
        if (this.binding?.transport === transport && this.lifecycle.isCurrent(scope)) callback(...args);
      };
    const transport: RealtimeTransport = this.transportFactory({
      onEvent: guard(this.callbacks.onEvent),
      onState: guard(this.callbacks.onState),
      onReconnect: guard(this.callbacks.onReconnect),
      onForceLogout: guard(this.callbacks.onForceLogout),
      onReconnectIn: guard(this.callbacks.onReconnectIn),
    }, scope.sessionId);
    this.binding = { scope, transport };
    transport.start();
  }

  public disconnect(): void {
    const previous = this.binding;
    this.binding = undefined;
    previous?.transport.stop();
    this.helloReady$.next(false);
    this.state.set('closed');
    this.clearReconnectIn();
  }

  public retryNow(): void {
    this.binding?.transport.retryNow();
  }

  /** A transport announced its next reconnect is scheduled in `ms` (emitted once on entering backoff).
   *  Record the wall-clock deadline and arm the countdown ticker that publishes the live remaining-ms onto
   *  {@link reconnectIn}. A non-positive/null value clears it. */
  private onReconnectIn(ms: number | null): void {
    if (ms == null || ms <= 0) {
      this.clearReconnectIn();
      return;
    }
    this.reconnectDeadline = Date.now() + ms;
    this.reconnectIn.set(ms);
    if (this.reconnectTicker) return;
    this.reconnectTicker = setInterval(() => {
      const remaining = Math.max(0, this.reconnectDeadline - Date.now());
      this.reconnectIn.set(remaining);
      if (remaining <= 0) {
        clearInterval(this.reconnectTicker);
        this.reconnectTicker = undefined;
      }
    }, 250);
  }

  /** Drop the countdown: stop the ticker, forget the deadline, null the signal. Called when the state
   *  leaves `reconnecting` and on a non-positive `onReconnectIn` (so a stale deadline can't keep ticking). */
  private clearReconnectIn(): void {
    if (this.reconnectTicker) {
      clearInterval(this.reconnectTicker);
      this.reconnectTicker = undefined;
    }
    this.reconnectDeadline = 0;
    this.reconnectIn.set(null);
  }

  ngOnDestroy(): void {
    this.disconnect();
  }

  /** Stop receiving on a server-initiated kick and report it. Session cleanup/navigation belongs to
   *  the application coordinator, not the transport. */
  private onForceLogout(reason?: string): void {
    this.disconnect();
    this.forcedLogout.next(reason);
  }
}
