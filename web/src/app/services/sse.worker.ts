/// <reference lib="webworker" />
/**
 * SSE downlink worker (browser-only). Owns a native `fetch` + `ReadableStream` SSE connection, the
 * reconnect/backoff loop and the browser online/offline fast-path — everything
 * that used to live on the main thread inside `WebsocketService`. Moving it off the main thread means SSE
 * parsing and backoff timers no longer contend with the virtual-scroll kernel or the Tiptap
 * editor; the realtime layer is fully decoupled from rendering.
 *
 * Auth: the browser stream is same-origin and authenticates via the httpOnly
 * session cookie — fetch's default `credentials: same-origin` attaches it. NO session token is held in the
 * worker. A 401 means the session is revoked/expired → the worker posts `force-logout` (main re-logs in)
 * and stops; it does NOT retry (that would just 401-loop).
 *
 * The shared, framework-independent SSE reader owns decoding, opening and receive-idle deadlines,
 * and attempt-scoped cancellation. This worker owns authentication, domain events and reconnects.
 *
 * `sw` is the typed worker global — cast through `unknown` because the app's tsconfig includes both
 * the `dom` and (via the reference above) `webworker` libs, which would otherwise make the bare
 * global `self` / `addEventListener` ambiguous.
 */
import { consumeSse } from '../../../../shared/sse-client';
import { consumeHttpStream } from '../../../../shared/http-stream';
import { SseReceiptCoalescer } from './sse-receipt-coalescer';
import {
  SSE_EVENT_FORCE_LOGOUT,
  type ToMain,
  type ToWorker,
} from './sse-worker-protocol';

const sw = self as unknown as DedicatedWorkerGlobalScope;

/** A revoked session stops reconnects and asks the main thread to log out. */
class AuthNeededError extends Error {
  constructor() {
    super('auth-needed');
    this.name = 'AuthNeededError';
  }
}

// --- connection state ---------------------------------------------------------

/** The SSE endpoint URL, supplied by main in the `start` message (kept out of the worker so it does
 *  not import the main-thread `constants.ts`). */
let url = '';
/** True while inside the run reconnect loop. Makes `start` idempotent. */
let running = false;
/** Set by `stop` so the loop exits without reconnecting. */
let manualClose = false;
/** Backoff step (increments on failure, resets after a valid HELLO). */
let attempt = 0;
/** Only a subsequent successful handshake emits the `reconnect` backfill pulse. */
let openedOnce = false;
let aborter: AbortController | undefined;
let receipts: SseReceiptCoalescer | undefined;
/** Resolver for the current `sleep`, so an `online` event can wake the backoff loop to retry at once. */
let sleepResolver: (() => void) | undefined;
const HELLO_TIMEOUT_MS = 10_000;

/** Post a message to the main thread. */
function post(msg: ToMain): void {
  sw.postMessage(msg);
}

// --- reconnect loop -----------------------------------------------------------

async function run(): Promise<void> {
  while (!manualClose) {
    try {
      await openOnce();
      if (manualClose) break;
      // Stream closed cleanly (e.g. a server restart) → back off and reconnect.
      await reconnectAfter();
    } catch (err) {
      if (manualClose) break;
      if (err instanceof AuthNeededError) {
        // 401: the session cookie is revoked/expired. There is no renew — tell main to re-login
        // (force-logout → redoLoginAuth) and stop, so we don't 401-loop. (A server-pushed FORCE_LOGOUT
        // frame takes the same path in `dispatch`.)
        manualClose = true;
        post({ type: 'force-logout' });
        break;
      }
      // Network / other error: back off and retry.
      await reconnectAfter();
    }
  }
  receipts?.stop();
  receipts = undefined;
  running = false;
  post({ type: 'state', state: 'closed' });
}

/** Flip to `reconnecting`, advance the backoff step, announce the scheduled delay (so main can render a
 *  live countdown), then sleep for it. An `online` event or `retry-now` resolves the sleep early (see
 *  `sleep`/`sleepResolver`); the loop then reopens at once and, on the next failure, calls this again —
 *  re-announcing a fresh deadline. No explicit clear: the next state transition (open/closed) lets main
 *  drop the countdown. */
async function reconnectAfter(): Promise<void> {
  post({ type: 'state', state: 'reconnecting' });
  attempt++;
  const ms = backoff();
  post({ type: 'reconnect-in', ms });
  await sleep(ms);
}

/** Open one SSE stream. Same-origin cookie auth: no token — fetch's default `credentials: same-origin`
 *  attaches the httpOnly session cookie. A 401 throws AuthNeededError. */
async function openOnce(): Promise<void> {
  const controller = new AbortController();
  aborter = controller;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await consumeSse(url, {
      transport: consumeHttpStream,
      signal: controller.signal,
      onResponse: (response) => {
        if (response.status === 401) throw new AuthNeededError();
      },
      onOpen: () => {
        deadline = setTimeout(() => controller.abort(), HELLO_TIMEOUT_MS);
        post({ type: 'state', state: 'open' });
      },
      onFrame: ({ event, data }) => {
        dispatch(event, data);
        // Only a validated HELLO completes the handshake, not headers or heartbeats.
        if (event === 'HELLO' && deadline !== undefined) {
          clearTimeout(deadline);
          deadline = undefined;
          attempt = 0;
          if (openedOnce) post({ type: 'reconnect' });
          openedOnce = true;
        }
      },
    });
  } finally {
    clearTimeout(deadline);
    aborter = undefined;
  }
}

function isCursor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isThreadCursor(value: unknown): value is number {
  return isCursor(value) && value <= 2147483647;
}

/** Dispatch by the event field: FORCE_LOGOUT ends the session; other frames go to main. */
function dispatch(event: string, rawData: string | undefined): void {
  const data = rawData ? JSON.parse(rawData) : undefined;
  // Throw through the shared reader to cancel the response and enter normal backoff.
  if (
    event === 'HELLO' &&
    (!isCursor(data?.userId) ||
      data.userId === 0 ||
      !isCursor(data.stateFeedEndId) ||
      !isThreadCursor(data.threadFeedEndId))
  )
    throw new Error('Invalid SSE HELLO');
  if (event === 'STATE_FEED_UPDATED' && !isCursor(data?.feedId))
    throw new Error('Invalid SSE state feed cursor');
  if (event === 'THREAD_FEED_UPDATED') {
    if (!isThreadCursor(data?.threadFeedEndId))
      throw new Error('Invalid SSE thread feed cursor');
    if (typeof data.sseUuid === 'string') {
      receipts?.queue({
        sseUuid: data.sseUuid,
        threadFeedEndId: data.threadFeedEndId,
      });
    }
  }
  if (event === SSE_EVENT_FORCE_LOGOUT) {
    // Server-initiated kick (all-device logout / password change). Tell main to clear state + re-login,
    // then stop our own loop so we don't reconnect against the invalidated session.
    manualClose = true;
    aborter?.abort();
    post({ type: 'force-logout' });
    return;
  }
  if (event === 'SSE_REPLACED') {
    manualClose = true;
    receipts?.stop();
    aborter?.abort();
    post({ type: 'replaced' });
    return;
  }
  post({
    type: 'event',
    payload: { event, status: 0, message: 'new message', data },
  });
}

/** Exponential backoff + full jitter: delay = random(0, min(1000·2^attempt, 30000)). Base 1s, cap 30s. */
function backoff(): number {
  const ceil = Math.min(1000 * 2 ** attempt, 30000);
  return Math.random() * ceil;
}

function sleep(ms: number): Promise<void> {
  sleepResolver = undefined;
  return new Promise<void>((resolve) => {
    const wake = (): void => {
      clearTimeout(timer);
      sleepResolver = undefined;
      resolve();
    };
    const timer = setTimeout(wake, ms);
    sleepResolver = wake;
  });
}

// --- browser online/offline (fast path) --------------------------------------

// DedicatedWorkerGlobalScope may receive `online`/`offline` directly, but browsers and WebViews do not
// guarantee that behavior. WorkerSseTransport therefore forwards the main-thread events through the
// protocol as a fallback. Both paths below are idempotent and share the same reconnect behavior.
function offline(): void {
  if (!running || manualClose) return;
  aborter?.abort();
}
function retryNow(): void {
  if (!running || manualClose || !sleepResolver) return;
  attempt = 0;
  sleepResolver();
}
sw.addEventListener('offline', offline);
sw.addEventListener('online', retryNow);

// --- main-thread messages -----------------------------------------------------

sw.addEventListener('message', (e: MessageEvent) => {
  const m = e.data as ToWorker;
  switch (m.type) {
    case 'start':
      if (running) return;
      url = m.url;
      receipts = new SseReceiptCoalescer(async (receipt, signal) => {
        const controller = new AbortController();
        const onAbort = () => controller.abort();
        const timer = setTimeout(() => controller.abort(), 2_000);
        signal.addEventListener('abort', onAbort, { once: true });
        try {
          const response = await fetch(`${url}/receipt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(receipt),
            signal: controller.signal,
            credentials: 'same-origin',
          });
          if (!response.ok) throw new Error('SSE receipt unavailable');
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
        }
      });
      running = true;
      manualClose = false;
      attempt = 0;
      openedOnce = false;
      post({ type: 'state', state: 'connecting' });
      void run();
      break;
    case 'stop':
      manualClose = true;
      aborter?.abort();
      sleepResolver?.();
      receipts?.stop();
      // Only run() releases ownership and publishes closed after cancellation.
      break;
    case 'network-offline':
      offline();
      break;
    case 'retry-now':
    case 'network-online':
      retryNow();
      break;
  }
});
