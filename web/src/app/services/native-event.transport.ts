import type { PlatformFcm } from './platform-bridge';

export type NativeEventCapability = Pick<
  PlatformFcm,
  'getConnState' | 'replayHello' | 'retryNow' | 'forceReconnect'
>;
import {
  RealtimeTransport,
  type ConnectionState,
  type RealtimeSink,
  type StandardMessage,
} from './realtime-transport';
import { SSE_EVENT_FORCE_LOGOUT } from './sse-worker-protocol';

/**
 * The Android realtime transport: consumes the `/events` frames Kotlin's RealtimeService forwards via
 * `window.__SOMS_EVENT__(envelope)`. The shared Rust runtime owns the SSE connection (the WebView does
 * NOT open its own worker on Android); this class is a passive listener that re-emits each frame onto the
 * {@link RealtimeSink} in the same `StandardMessage` shape the worker transport produces, so all downstream
 * consumers are identical across platforms.
 *
 * Connection state arrives via `window.__SOMS_CONN_STATE__` (Kotlin pushes connect/reconnect/close). On
 * `start` the current state is seeded from `SomsFcm.getConnState()`, because Kotlin only pushes on
 * *transitions* — a freshly-booted WebView (or a renderer-reclaim reload) would otherwise not know the
 * live state until the next transition, leaving the banner stale.
 *
 * There is no token handshake and no reconnect backoff here: Rust authenticates and owns connection
 * policy; Kotlin supplies OS service/connectivity adapters. `stop` only detaches
 * the JS listeners (logout / origin swap) — it does NOT close the native stream, whose lifecycle is
 * owned by Rust using admitted session and platform lifecycle facts.
 */
export class NativeEventTransport extends RealtimeTransport {
  /** Guards idempotent start/stop (the facade may call start on every visibility transition). */
  private installed = false;
  /** Mirrors the worker's `openedOnce`: only an open AFTER the first emits the reconnect backfill pulse, so
   *  the initial connect doesn't spuriously fire `reconnect$` (downstream boots the list + catch-up itself
   *  via its own DB-ready trigger). Reset on `stop` so a fresh start treats the next open as the first. */
  private openedOnce = false;
  private generation = 0;
  private eventHook?: (message: StandardMessage) => void;
  private stateHook?: (state: string) => void;
  private reconnectHook?: (ms: number) => void;

  constructor(
    sink: RealtimeSink,
    private readonly loginSessionId: string | null,
    private readonly fcm: NativeEventCapability,
  ) {
    super(sink);
  }

  start(): void {
    if (this.installed) return;
    this.installed = true;
    const generation = ++this.generation;
    const active = () => this.installed && this.generation === generation;
    // Kotlin → JS: one /events frame. FORCE_LOGOUT is intercepted (the facade re-logs in).
    // Everything else is re-emitted as a
    // StandardMessage in the exact shape the worker transport produces.
    window.__SOMS_EVENT__ = this.eventHook = (envelope: StandardMessage) => {
      if (!active()) return;
      // This check runs at WebView delivery, after native and JavaScript queue waits. Never
      // supply a missing UUID from current renderer state or accept an old login's envelope.
      if (
        this.loginSessionId === null ||
        envelope.loginSessionId !== this.loginSessionId
      )
        return;
      if (envelope.event === SSE_EVENT_FORCE_LOGOUT) {
        this.sink.onForceLogout(envelope.message || undefined);
        return;
      }
      this.sink.onEvent(envelope);
    };
    // Kotlin → JS: connection-state transitions (mirrors the worker's `state` messages). Routed through
    // onConnState so an open-after-the-first also emits the reconnect backfill pulse.
    window.__SOMS_CONN_STATE__ = this.stateHook = (state: string) => {
      if (!active()) return;
      this.onConnState(state as ConnectionState);
    };
    // Android adapter → JS: the shared runtime's next-reconnect deadline, so the chip can
    // render a live countdown (the facade owns the clock; this just hands it the deadline).
    window.__SOMS_RECONNECT_IN__ = this.reconnectHook = (ms: number) => {
      if (!active()) return;
      this.sink.onReconnectIn(ms);
    };
    // Seed the current state — Kotlin won't re-push on a fresh WebView attach. This transport only runs
    // on the Android host, so the FCM bridge is required — call it directly; a missing bridge is a
    // wiring bug that should surface, not be swallowed.
    const fcm = this.fcm;
    const live = fcm.getConnState();
    if (live === 'open') {
      // The native stream was RETAINED across this webview attach (renderer reclaim) or the FGS opened it
      // before the webview mounted (cold start). Kotlin pushes conn-state only on TRANSITIONS, so a
      // retained-open stream would never push 'open' to this fresh webview → seed it ourselves (else the
      // banner stays 'closed' despite a live connection). Then replay the cached+merged HELLO: a retained
      // stream does NOT re-push HELLO (sent once per register), yet this webview needs it to bootstrap.
      // (Fresh transport instance → onConnState('open') sets openedOnce without a reconnect pulse; the
      // replayed HELLO clears the facade's handshake timeout.)
      this.onConnState('open');
      fcm.replayHello();
    } else if (live) {
      this.onConnState(live as ConnectionState);
    }
  }

  /** A connection-state transition from Kotlin. Forwards it to the banner, AND emits the reconnect backfill
   *  pulse on every open after the first — so a native reconnect (Android resume after the stream was
   *  dropped, or a transient-drop recovery) drives the SAME downstream backfill the worker transport does:
   *  `ThreadRepository` force-reboots the list snapshot and drains the unified state feed
   *  bodies. Without this, `reconnect$` (and thus post-resume catch-up) would be dead on Android, since the
   *  native transport owns no connection of its own to observe. */
  private onConnState(state: ConnectionState): void {
    this.sink.onState(state);
    if (state === 'open') {
      if (this.openedOnce) this.sink.onReconnect();
      else this.openedOnce = true;
    }
  }

  stop(): void {
    if (!this.installed) return;
    this.installed = false;
    this.openedOnce = false;
    // Detach the listeners so Kotlin's forwarded frames become no-ops (`window.__SOMS_EVENT__ && ...`).
    // The stream's Rust-owned lifecycle is independent of these renderer hooks.
    if (window.__SOMS_EVENT__ === this.eventHook)
      window.__SOMS_EVENT__ = () => {};
    if (window.__SOMS_CONN_STATE__ === this.stateHook)
      window.__SOMS_CONN_STATE__ = () => {};
    if (window.__SOMS_RECONNECT_IN__ === this.reconnectHook)
      window.__SOMS_RECONNECT_IN__ = () => {};
    this.sink.onState('closed');
  }

  /** User-initiated retry (the disconnected chip). Routes through `SomsFcm.retryNow()` → an ACTION_RETRY
   *  Intent that asks Rust to cancel pending backoff + reconnect at once (parity with the worker's
   *  retry-now and Rust's sse_net). The scheduled backoff is voided, so drop the countdown; a fresh
   *  deadline is pushed on the next failure, success clears it via the state transition. */
  override retryNow(): void {
    this.sink.onReconnectIn(null);
    this.fcm.retryNow();
  }

  /** Ask the shared Rust runtime to reconnect (the HELLO-timeout path). Unlike retryNow, this also
   *  replaces an open stream. stop/start would only reattach renderer hooks, not reconnect Rust's socket. */
  override forceReconnect(): void {
    this.fcm.forceReconnect();
  }
}
