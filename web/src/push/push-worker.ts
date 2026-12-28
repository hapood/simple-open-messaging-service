/// <reference lib="webworker" />
import type { PushWakePayload } from '../../../shared/push-wake';
import type { NotificationDescriptor } from '../app/services/notification-descriptor.model';
import { threadNotificationCopy } from '../app/services/thread-notification-copy';
import { parseNotificationIntent } from '../../../shared/notification-opening';
import { BrowserNotificationCards } from './notification-cards';
import { API_PREFIX } from '../app/services/constants';
import { SOMS_NOTIF_MSG, parseNotificationCommand, type FeedTarget } from '../app/services/sw-notif-protocol';
import { BrowserClientStorage } from '../app/services/browser-client-storage';
import { BrowserPreferenceStorage } from '../app/services/preference-storage';
import { BrowserAppStateStorage } from '../app/services/browser-app-state-storage';
import { projectNotificationTarget } from '../app/services/push-thread-sync';
import { currentLogin, synchronizeFeeds } from '../app/services/synchronize-feeds';
import en from '../app/i18n/en.json';
import zh from '../app/i18n/zh-CN.json';
import { activePageClientId } from '../app/services/active-page';
import { SessionStore } from '../app/services/session/session-store';

export function installPushWorker(scope: ServiceWorkerGlobalScope): void {
  const preferences = new BrowserPreferenceStorage();
  const cards = new BrowserNotificationCards(
    scope.registration,
    async () =>
      (await preferences.get<string>('notificationAlertPolicy')) ?? undefined,
  );
  const sessionStore = new SessionStore(new BrowserAppStateStorage());

  async function activeCache() {
    const saved = await sessionStore.read();
    return saved.lifecycleState === 'active' ? saved.session : null;
  }

  // ── push registration (platform capability; independent of any page) ──────────
  // The worker is the source of truth for the browser's subscription: it reads or
  // creates it, compares it with the session's server-side slot (reported through
  // HELLO, forwarded as PUSH_STATE), and POSTs /devices/register itself using the
  // same-origin session cookie. No Angular service participates.
  const pushState = {
    serverToken: null as string | null,
    blocked: false,
    attempts: 0,
    retry: undefined as ReturnType<typeof setTimeout> | undefined,
  };

  function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
    const raw = atob(
      (base64 + '='.repeat((4 - (base64.length % 4)) % 4))
        .replace(/-/g, '+')
        .replace(/_/g, '/'),
    );
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  function base64UrlEncode(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let raw = '';
    for (const byte of bytes) raw += String.fromCharCode(byte);
    return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /** Stable client installation id for diagnostics, persisted in app-state. */
  async function clientDeviceId(): Promise<string> {
    const storage = new BrowserAppStateStorage();
    const stored = await storage.get<unknown>('pushDeviceId');
    if (typeof stored === 'string' && stored.length > 0 && stored.length <= 127)
      return stored;
    const created = crypto.randomUUID();
    await storage.set('pushDeviceId', created);
    return created;
  }

  async function ensureSubscription(): Promise<PushSubscription | null> {
    const existing = await scope.registration.pushManager.getSubscription();
    if (existing) return existing;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted')
      return null;
    const response = await fetch(API_PREFIX + '/notifications/vapid-key', {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error('VAPID key unavailable');
    const publicKey = (await response.json())?.data?.publicKey;
    if (typeof publicKey !== 'string' || !publicKey) return null;
    return scope.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  async function pushRegister(): Promise<void> {
    const saved = await sessionStore.read();
    const active = saved.lifecycleState === 'active' ? saved.session : null;
    if (!active) {
      pushState.serverToken = null;
      pushState.blocked = false;
      return;
    }
    const identity = saved.identity;
    if (!identity) return; // HELLO identity not yet bound; a PUSH_STATE event retries.
    if (pushState.blocked) return;
    const subscription = await ensureSubscription();
    // Denied permission or unavailable platform waits for a new external event.
    if (!subscription) return;
    if (pushState.serverToken === subscription.endpoint) return;
    const p256dh = subscription.getKey('p256dh');
    const auth = subscription.getKey('auth');
    if (!p256dh || !auth) throw new Error('Missing push encryption keys');
    const response = await fetch(API_PREFIX + '/devices/register', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: identity.serverSessionId,
        platform: 'WEB',
        token: subscription.endpoint,
        p256dh: base64UrlEncode(p256dh),
        auth: base64UrlEncode(auth),
        deviceId: await clientDeviceId(),
      }),
      signal: AbortSignal.timeout(20000),
    });
    const body = (await response.json().catch(() => null)) as {
      code?: number;
      message?: string;
      data?: { sessionId?: number };
    } | null;
    if (body?.code === 10002) {
      // A newer login owns this installation token; stop until the session changes.
      pushState.blocked = true;
      return;
    }
    if (
      !response.ok ||
      body?.code !== 0 ||
      body.data?.sessionId !== identity.serverSessionId
    )
      throw new Error(body?.message || 'Push registration failed');
    pushState.serverToken = subscription.endpoint;
  }

  async function attemptPushRegister(): Promise<void> {
    const run = () => pushRegister();
    try {
      if (scope.navigator.locks)
        await scope.navigator.locks.request('soms-push-registration', run);
      else await run();
      pushState.attempts = 0;
    } catch (error) {
      console.warn('[push] registration failed; next event retries', error);
      // Bounded retry of this failed operation; the worker may be terminated
      // before the timer fires, in which case the next trigger retries.
      if (++pushState.attempts <= 5) {
        clearTimeout(pushState.retry);
        pushState.retry = setTimeout(
          () => void attemptPushRegister(),
          Math.min(30000, 1000 * 2 ** pushState.attempts),
        );
      }
    }
  }

  // null means no focused chat; undefined means the foreground page could not answer.
  async function focusedThread(loginSessionId: string): Promise<number | null | undefined> {
    const id = await activePageClientId(scope.navigator.locks);
    if (!id) return null;
    const pages = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const page = pages.find(p => p.id === id && p.focused && p.visibilityState === 'visible');
    if (!page) return null;
    const { port1, port2 } = new MessageChannel();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<number | null | undefined>(resolve => {
        timeout = setTimeout(() => resolve(undefined), 500);
        port1.onmessage = ({ data }) => {
          if (data?.loginSessionId !== loginSessionId) return resolve(undefined);
          const threadId = data.threadId;
          resolve(threadId === null || (Number.isSafeInteger(threadId) && threadId > 0)
            ? threadId : undefined);
        };
        page.postMessage({ type: SOMS_NOTIF_MSG.FOCUSED_THREAD, loginSessionId }, [port2]);
      });
    } catch {
      return undefined;
    } finally {
      clearTimeout(timeout);
      port1.close();
      port2.close();
    }
  }

  async function present(batch: NotificationDescriptor[], serverSessionId: number, loginSessionId: string) {
    const focus = batch.some(d => d.data.target.kind === 'thread' && d.count > 0)
      ? await focusedThread(loginSessionId) : null;
    if ((await activeCache())?.id !== loginSessionId) return;
    const eligible = batch.flatMap(d => {
      const target = d.data.target;
      if (target.kind !== 'thread' || d.count === 0) return [d];
      if (focus === undefined) return [];
      return [target.threadId === focus ? { ...d, count: 0 } : d];
    });
    for (const descriptor of await cards.limit(loginSessionId, eligible)) {
      if (descriptor.count === 0) await cards.remove(descriptor.data.target, loginSessionId);
      else await cards.show(descriptor, serverSessionId, loginSessionId);
    }
  }

  let homeReady: ((client: WindowClient, loginSessionId: string) => void) | undefined;

  scope.addEventListener('message', (event) => {
    const data = parseNotificationCommand(event.data);
    if (!data) return;
    if (data.type === SOMS_NOTIF_MSG.PUSH_STATE) {
      // HELLO forwarded from the page: the server's current registration for
      // this session. The worker reconciles its own subscription against it.
      pushState.serverToken = data.push?.token ?? null;
      event.waitUntil(attemptPushRegister());
      return;
    }
    if (data.type === SOMS_NOTIF_MSG.PUSH_ENABLE) {
      // Permission was granted (or re-enabled) in a page context; the only
      // subscription-creating gesture that requires a window.
      event.waitUntil(attemptPushRegister());
      return;
    }
    if (data.type === SOMS_NOTIF_MSG.SYNC) {
      event.waitUntil(synchronizeTargets(data.targets, data.loginSessionId).catch(error =>
        console.warn('[feed] SSE sync failed; next wake retries', error)));
      return;
    }
    if (data.type === SOMS_NOTIF_MSG.HOME_INITIALIZE) {
      event.waitUntil((async () => {
        try {
          if (!scope.navigator.locks) throw new Error('Notification cleanup requires Web Locks');
          await scope.navigator.locks.request('soms-notification-projection', async () => {
            const cache = await activeCache();
            if (!cache || cache.id !== data.loginSessionId)
              throw new Error('Notification cleanup session expired');
            await cards.clearOtherSessions(cache.id);
          });
          event.ports[0]?.postMessage({ ok: true });
          const source = event.source;
          if (source && 'type' in source && source.type === 'window')
            homeReady?.(source as WindowClient, data.loginSessionId);
        } catch (error) {
          event.ports[0]?.postMessage({ ok: false, error: String(error) });
        } finally {
          event.ports[0]?.close();
        }
      })());
      return;
    }
    if (data.type === SOMS_NOTIF_MSG.RESET) {
      cards.reset();
      return;
    }
    if (data.type !== SOMS_NOTIF_MSG.TARGET_CHANGED || !scope.navigator.locks) return;
    event.waitUntil(
      scope.navigator.locks.request(
        'soms-notification-projection',
        async () => {
          const login = await sessionStore.read();
          const target = data.target;
          if (
            login.lifecycleState !== 'active' ||
            !login.identity ||
            data.loginSessionId !== login.session?.id
          )
            return;
          const cache = login.session;
          if (!(await currentLogin(sessionStore, login))) return;
          if (cache) {
            const storage = new BrowserClientStorage();
            storage.bindSessionCache(cache);
            try {
              await storage.openExistingForUser();
              const language = (await preferences.get<string>('language')) ?? scope.navigator.language;
              const descriptor = await projectNotificationTarget(storage,
                target, preferences, threadNotificationCopy(language));
              if (!descriptor) await cards.remove(target, cache.id);
              else await present([descriptor], login.identity.serverSessionId, cache.id);
            } finally {
              await storage.close();
            }
            return;
          }
        },
      ),
    );
  });

  scope.addEventListener('pushsubscriptionchange', (event) => {
    (event as ExtendableEvent).waitUntil(
      (async () => {
        // The browser rotated or dropped the subscription. Forget the known
        // server slot so the worker re-registers whatever the push manager now
        // offers, subscribing fresh when it offers nothing — no page required.
        pushState.serverToken = null;
        pushState.attempts = 0;
        await attemptPushRegister();
      })(),
    );
  });

  type FeedWake =
    | { type: 'PUSH_HEALTH_PROBE'; probeId: string }
    | { type: 'NEW_MESSAGE' | 'REQUEST_ATTENTION'; targets: [FeedTarget, ...FeedTarget[]] };

  function decodeFeedWake(data: PushWakePayload): FeedWake | null {
    if (data.type === 'PUSH_HEALTH_PROBE') {
      // The probe ID must occupy exactly one path segment in the ACK URL.
      const { probeId } = data;
      if (
        typeof probeId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(probeId)
      ) return null;
      return data;
    }
    // Web Push carries the shared numeric business payload without FCM encoding.
    if ('stateFeedEndId' in data) {
      const state: FeedTarget = { stream: 'state', feedId: data.stateFeedEndId };
      return { type: data.type, targets: 'threadFeedEndId' in data
        ? [state, { stream: 'thread', feedId: data.threadFeedEndId }]
        : [state] };
    }
    return { type: data.type,
      targets: [{ stream: 'thread', feedId: data.threadFeedEndId }] };
  }

  async function synchronizeWake(payload: FeedWake): Promise<void> {
        if (payload.type === 'PUSH_HEALTH_PROBE') {
          const cache = await activeCache();
          if (!cache) return;
          const response = await fetch(
            API_PREFIX + '/devices/push-probes/' + payload.probeId + '/ack',
            {
              method: 'POST',
              credentials: 'same-origin',
              signal: AbortSignal.timeout(10000),
            },
          );
          // A logout or account/session switch must not display an old session's probe.
          if (
            !response.ok ||
            (await response.json())?.code !== 0 ||
            (await activeCache())?.id !== cache.id
          )
            return;
          const language =
            (await preferences.get<string>('language')) ??
            scope.navigator.language;
          const locale = language?.startsWith('zh') ? zh : en;
          await scope.registration.showNotification(
            locale.settings.pushProbeTitle,
            {
              body: locale.settings.pushProbeNotification,
              tag: 'soms-push-probe',
            },
          );
          return;
        }
        const cache = await activeCache();
        if (!cache) return;
        await synchronizeTargets(payload.targets, cache.id);
  }

  function synchronizeTargets(
    targets: readonly FeedTarget[],
    loginSessionId: string,
  ): Promise<void> {
    let pages: readonly WindowClient[] = [];
    return synchronizeFeeds(targets, loginSessionId, message => {
      for (const page of pages) page.postMessage(message);
    }, {
      navigator: scope.navigator,
      sessionStore,
      preferences,
      async capturePages() {
        pages = await scope.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
      },
      async publish(notifications, serverSessionId) {
        await present(notifications, serverSessionId, loginSessionId);
      },
    });
  }

  scope.addEventListener('push', (event) => {
    let payload: FeedWake | null;
    try {
      if (!event.data) return;
      payload = decodeFeedWake(event.data.json());
    } catch {
      return;
    }
    if (!payload) return;
    event.waitUntil(synchronizeWake(payload).catch((error) =>
      console.warn('[feed] push sync failed; next wake retries', error),
    ));
  });

  let finishActiveDelivery: (() => void) | undefined;

  scope.addEventListener('notificationclick', (event) => {
    finishActiveDelivery?.();
    let active = true;
    let replyPort: MessagePort | undefined;
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const finishDelivery = () => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      replyPort?.postMessage('expired');
      replyPort?.close();
      if (finishActiveDelivery === finishDelivery) {
        finishActiveDelivery = undefined;
        homeReady = undefined;
      }
      finish();
    };
    const timer = setTimeout(finishDelivery, 30_000);
    finishActiveDelivery = finishDelivery;
    const intent = parseNotificationIntent(event.notification.data);
    const deliver = async () => {
      if (!intent || intent.notificationId !== event.notification.tag ||
          intent.loginSessionId !== (await activeCache())?.id) return;
      if (!active) return;
      const activeId = scope.navigator.locks
        ? await activePageClientId(scope.navigator.locks) : undefined;
      if (!active) return;
      const pages = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (!active) return;
      const windows = (pages as WindowClient[]).filter(candidate => {
        const pathname = new URL(candidate.url).pathname;
        return pathname !== '/admin' && !pathname.startsWith('/admin/');
      });
      let page = windows.find(candidate => candidate.id === activeId) ??
        windows.find(candidate => candidate.focused) ??
        windows.find(candidate => candidate.visibilityState === 'visible') ?? windows[0];
      if (!active) return;
      if (!page) {
        // Install readiness before opening the page: Home may initialize before
        // openWindow resolves. The click task owns and releases this subscription.
        const ready = new Promise<WindowClient>(resolve => {
          homeReady = (client, loginSessionId) => {
            if (active && loginSessionId === intent.loginSessionId) {
              homeReady = undefined;
              resolve(client);
            }
          };
        });
        const opened = await scope.clients.openWindow('/');
        if (!active || !opened) return;
        const destination = await Promise.race([ready, finished.then(() => null)]);
        if (!active || !destination) return;
        page = destination;
      }
      if (page) {
        const channel = new MessageChannel();
        replyPort = channel.port1;
        replyPort.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (!active) return;
          if (data === 'consumed') event.notification.close();
          finishDelivery();
        };
        replyPort.onmessageerror = finishDelivery;
        try {
          page.postMessage({
            type: SOMS_NOTIF_MSG.OPEN,
            ...intent,
          }, [channel.port2]);
        } catch (error) {
          channel.port2.close();
          throw error;
        }
        void page.focus().catch(error => console.warn('[push] page focus failed', error));
        await finished;
        return;
      }

    };
    // Cancellation settles event lifetime even if a browser operation is still pending.
    // Continuations check ownership before publishing another navigation request.
    event.waitUntil(Promise.race([deliver(), finished])
      .catch(error => console.warn('[push] notification delivery failed', error))
      .finally(finishDelivery));
  });
}

if (
  typeof ServiceWorkerGlobalScope !== 'undefined' &&
  self instanceof ServiceWorkerGlobalScope
)
  installPushWorker(self);
