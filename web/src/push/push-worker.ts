/// <reference lib="webworker" />
import type { PushWakePayload } from '../../../shared/push-wake';
import { threadNotificationCopy } from '../app/services/thread-notification-copy';
import { parseNotificationIntent } from '../../../shared/notification-opening';
import { BrowserNotificationCards } from './notification-cards';
import { API_PREFIX } from '../app/services/constants';
import { SOMS_NOTIF_MSG, parseNotificationCommand, type FeedTarget } from '../app/services/sw-notif-protocol';
import { BrowserClientStorage } from '../app/services/browser-client-storage';
import { BrowserPreferenceStorage } from '../app/services/preference-storage';
import { BrowserAppStateStorage } from '../app/services/browser-app-state-storage';
import type { NotificationDescriptor } from '../app/services/notification-descriptor.model';
import { projectNotificationTarget, syncPushThreads } from '../app/services/push-thread-sync';
import {
  advanceNotificationSince,
} from '../app/services/browser-notification-checkpoint';
import en from '../app/i18n/en.json';
import zh from '../app/i18n/zh-CN.json';
import { activePageClientId } from '../app/services/active-page';
import {
  SessionStore,
  type SessionStoreRecord,
} from '../app/services/session/session-store';
import { syncPushState } from '../app/services/push-state-sync';
import {
  friendRequestNotification,
  friendRequestNotificationChanged,
  requestNotificationSettings,
} from '../app/services/request-notification';

export function installPushWorker(scope: ServiceWorkerGlobalScope): void {
  const preferences = new BrowserPreferenceStorage();
  const cards = new BrowserNotificationCards(
    scope.registration,
    async () =>
      (await preferences.get<string>('notificationAlertPolicy')) ?? undefined,
  );
  const sessionStore = new SessionStore(new BrowserAppStateStorage());

  async function currentLogin(captured: SessionStoreRecord): Promise<boolean> {
    const current = await sessionStore.read();
    return (
      current.lifecycleState === 'active' &&
      captured.lifecycleState === 'active' &&
      current.session?.id === captured.session?.id &&
      current.identity?.userId === captured.identity?.userId &&
      current.identity?.serverSessionId === captured.identity?.serverSessionId
    );
  }

  async function activeCache() {
    const saved = await sessionStore.read();
    return saved.lifecycleState === 'active' ? saved.session : null;
  }

  let homeReady: ((client: WindowClient, loginSessionId: string) => void) | undefined;

  scope.addEventListener('message', (event) => {
    const data = parseNotificationCommand(event.data);
    if (!data) return;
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
          if (!(await currentLogin(login))) return;
          if (cache) {
            const storage = new BrowserClientStorage();
            storage.bindSessionCache(cache);
            try {
              await storage.openExistingForUser(String(login.identity.userId));
              const language = (await preferences.get<string>('language')) ?? scope.navigator.language;
              const descriptor = await projectNotificationTarget(storage, login.identity.userId,
                target, preferences, threadNotificationCopy(language));
              const [capped] = descriptor ? await cards.limit(cache.id, [descriptor]) : [];
              if (!capped || capped.count === 0) await cards.remove(target, cache.id);
              else await cards.show(capped, login.identity.serverSessionId, cache.id);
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
        for (const client of await scope.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        }))
          client.postMessage({ type: 'soms-push-subscription-changed' });
        // With no open page, the next HELLO registers the browser's current subscription.
      })(),
    );
  });

  type FeedWake =
    | { type: 'PUSH_HEALTH_PROBE'; probeId: string }
    | { type: 'NEW_MESSAGE' | 'REQUEST_ATTENTION'; targets: [FeedTarget, ...FeedTarget[]] };

  function decodeFeedWake(data: PushWakePayload): FeedWake {
    if (data.type === 'PUSH_HEALTH_PROBE') return data;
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

  // Both entry points execute in this Service Worker. No page owns a second
  // feed drain or hands notification projection over on foreground changes.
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

  async function synchronizeTargets(targets: readonly FeedTarget[], loginSessionId: string): Promise<void> {
        if (!scope.navigator.locks) throw new Error('Feed synchronization requires Web Locks');
        await scope.navigator.locks.request(
          'soms-notification-projection',
          async () => {
            const login = await sessionStore.read();
            if (
              login.lifecycleState !== 'active' ||
              !login.identity ||
              !login.session ||
              login.session.id !== loginSessionId
            )
              return;
            const { userId, serverSessionId: postingSessionId } =
              login.identity;
            const cache = login.session;
            const storage = new BrowserClientStorage();
            storage.bindSessionCache(cache);
            try {
              await storage.openExistingForUser(String(userId));
              const current = async () =>
                (await currentLogin(login)) && storage.ready();
              if (!(await current())) return;
              const language =
                (await preferences.get<string>('language')) ??
                scope.navigator.language;
              const copy = threadNotificationCopy(language);
              const commitPages = await scope.clients.matchAll({
                type: 'window',
                includeUncontrolled: true,
              });
              const notifications: NotificationDescriptor[] = [];
              const failures: Error[] = [];
              // State heads precede thread projection when both streams are requested.
              for (const target of targets.filter(target => target.stream === 'state')) {
                const before = await storage.readAccountState();
                const stateResult = await syncPushState(
                      storage,
                      target.feedId,
                      async (body) => {
                        if (!(await current()))
                          throw new Error('notification account expired');
                        const params = new URLSearchParams(
                          Object.entries(body).map(([key, value]) => [
                            key,
                            String(value),
                          ]),
                        );
                        const response = await fetch(
                          API_PREFIX + '/user/state-feed?' + params,
                          {
                            credentials: 'same-origin',
                            signal: AbortSignal.timeout(20000),
                          },
                        );
                        if (!response.ok)
                          throw new Error(`state feed HTTP ${response.status}`);
                        if (!(await current()))
                          throw new Error('notification account expired');
                        return response.json();
                      },
                    );
                 await advanceNotificationSince(stateResult.cursor, 'state');
                if (stateResult.error !== undefined)
                  failures.push(new Error('State feed synchronization did not complete', { cause: stateResult.error }));
                const after = await storage.readAccountState();
                if (friendRequestNotificationChanged(before, after)) {
                  const descriptor = friendRequestNotification(
                    after, await requestNotificationSettings(preferences, copy.lang));
                  descriptor.silent ||= BigInt(after.intentRequestEndId ?? '0')
                    <= BigInt(before.intentRequestEndId ?? '0');
                  notifications.push(descriptor);
                }
                for (const page of commitPages) page.postMessage({
                  type: SOMS_NOTIF_MSG.STATE_COMMITTED,
                  loginSessionId: cache.id,
                  userId,
                  feedId: stateResult.cursor,
                });
              }
              for (const target of targets.filter(target => target.stream === 'thread')) {
                const result = await syncPushThreads(
                      storage,
                      userId,
                      target.feedId,
                      async (body) => {
                        if (!(await current()))
                          throw new Error('notification account expired');
                        const response = await fetch(
                          API_PREFIX + '/thread-feed',
                          {
                            method: 'POST',
                            credentials: 'same-origin',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify(body),
                            signal: AbortSignal.timeout(20000),
                          },
                        );
                        if (!response.ok)
                          throw new Error(
                            `thread feed HTTP ${response.status}`,
                          );
                        if (!(await current()))
                          throw new Error('notification account expired');
                        return response.json();
                      },
                      preferences,
                      copy,
                      feedId => {
                        for (const page of commitPages) page.postMessage({
                          type: SOMS_NOTIF_MSG.THREAD_COMMITTED,
                          loginSessionId: cache.id,
                          userId,
                          feedId,
                        });
                      },
                    );
                notifications.push(...result.notifications);
                if (result.consumed) await advanceNotificationSince(result.cursor);
                if (result.error !== undefined)
                  failures.push(new Error('Thread feed synchronization did not complete', { cause: result.error }));
              }
              // TODO: Apply notification suppression from the unified session-owned
              // focused-thread facts. Until then, use ordinary notification policy.
              for (const descriptor of await cards.limit(cache.id, notifications)) {
                const target = descriptor.data.target;
                if (descriptor.count === 0)
                  await cards.remove(target, cache.id);
                else {
                  await cards.show(descriptor, postingSessionId, cache.id);
                }
              }
              if (failures.length) throw new AggregateError(failures, 'Feed synchronization incomplete');
            } finally {
              await storage.close();
            }
          },
        );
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
