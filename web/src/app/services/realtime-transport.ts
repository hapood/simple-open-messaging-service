/** Browser Worker and native Rust own network policy; the UI binds after login. */
/** A single inbound SSE business event, in the shape every downstream consumer already reads from
 *  {@link WebsocketService.eventSubject}. `event` is the server-named SSE event type dispatched on;
 *  `data` is its parsed JSON payload. */
export interface StandardMessage<T = any> {
  event: string;
  status: number;
  message: string;
  data?: T;
  /** Native events carry the Rust login owner across live, replay and local-completion delivery. */
  loginSessionId?: string;
}

/** Connection state — the single source of truth the UI reads (via the ConnectionBanner) to surface
 *  connection problems. Mirrors the worker's `WorkerState`.
 *
 *  `disconnected` (Android-only, from Kotlin's ConnectivityManager observer) means the DEVICE is offline —
 *  distinct from `reconnecting` (the server is unreachable but the network is up): there is no point retrying
 *  until the OS network returns, so it shows a static "no network" label with no countdown. The worker/desktop
 *  transports never emit it (they go straight to `reconnecting` on a drop). */
export type ConnectionState =
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'disconnected'
  | 'closed';

/** The outputs every transport produces, funneled into the facade's single set of subjects/signal. The
 *  transport is a pure producer; the facade owns the public `eventSubject`/`state`/`reconnect$` and the
 *  FORCE_LOGOUT side-effect (re-login). */
export interface RealtimeCallbacks {
  onEvent(message: StandardMessage): void;
  onState(state: ConnectionState): void;
  onReconnect(): void;
  /** Server-initiated kick. `reason` is the FORCE_LOGOUT frame's message (the revoke reason, e.g.
   *  'device_revoke'), threaded so the facade can surface a reason-aware login notice; undefined on
   *  transports that don't carry it (the worker path). */
  onForceLogout(reason?: string): void;
  /** The transport pushed the scheduled delay (ms) until its NEXT reconnect attempt — emitted ONCE when it
   *  enters a backoff sleep, not on every tick. The facade owns the live countdown clock: it records the
   *  deadline and decrements a public signal on a 250ms ticker, so transports never pay per-tick
   *  cross-thread traffic. `null`/non-positive clears it (and the facade also clears on any state that
   *  leaves `reconnecting`, so transports needn't emit a clear). Absent on transports/platforms that don't
   *  expose their backoff — the chip then falls back to the plain "reconnecting" label. */
  onReconnectIn(ms: number | null): void;
}

/** Abstract realtime transport — the swappable platform adapter. Subclasses push inbound events + state
 *  through the {@link RealtimeCallbacks}; the facade drives `start`/`stop`/`retryNow`. */
export abstract class RealtimeTransport {
  constructor(protected readonly callbacks: RealtimeCallbacks) {}

  /** Begin receiving (idempotent — no-op if already started). */
  abstract start(): void;

  /** Stop receiving (idempotent — no-op if already stopped). */
  abstract stop(): void;

  /** User-initiated retry (the disconnected chip was clicked). Default no-op — correct for transports
   *  whose platform owns its own reconnect backoff (e.g. the native transport). */
  retryNow(): void {}
}
