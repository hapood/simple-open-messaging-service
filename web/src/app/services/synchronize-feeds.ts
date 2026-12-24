import { BrowserAppStateStorage } from './browser-app-state-storage';
import { BrowserClientStorage } from './browser-client-storage';
import { advanceNotificationSince } from './browser-notification-checkpoint';
import { API_PREFIX } from './constants';
import type { NotificationDescriptor } from './notification-descriptor.model';
import type { BrowserPreferenceStorage } from './preference-storage';
import { syncPushState } from './push-state-sync';
import { syncPushThreads } from './push-thread-sync';
import {
  friendRequestNotification,
  friendRequestNotificationChanged,
  requestNotificationSettings,
} from './request-notification';
import { SessionStore, type SessionStoreRecord } from './session/session-store';
import {
  SOMS_NOTIF_MSG,
  type FeedTarget,
  type SwNotifMessage,
} from './sw-notif-protocol';
import { syncThreadFeed } from './thread-feed-sync';
import { threadNotificationCopy } from './thread-notification-copy';

interface WorkerProjection {
  navigator: Pick<Navigator, 'locks' | 'language'>;
  sessionStore: SessionStore;
  preferences: BrowserPreferenceStorage;
  capturePages(): Promise<void>;
  publish(
    notifications: NotificationDescriptor[],
    serverSessionId: number,
  ): Promise<void>;
}

export async function currentLogin(
  sessionStore: SessionStore,
  captured: SessionStoreRecord,
): Promise<boolean> {
  const current = await sessionStore.read();
  return (
    current.lifecycleState === 'active' &&
    captured.lifecycleState === 'active' &&
    current.session?.id === captured.session?.id &&
    current.identity?.userId === captured.identity?.userId &&
    current.identity?.serverSessionId === captured.identity?.serverSessionId
  );
}

/** Pages share the worker's drain and checkpoints but never project OS notifications. */
export async function synchronizeFeeds(
  targets: readonly FeedTarget[],
  loginSessionId: string,
  commit: (message: SwNotifMessage) => void,
  worker?: WorkerProjection,
): Promise<void> {
  const { locks } = worker?.navigator ?? navigator;
  if (!locks) throw new Error('Feed synchronization requires Web Locks');
  await locks.request('soms-notification-projection', async () => {
    const sessionStore =
      worker?.sessionStore ?? new SessionStore(new BrowserAppStateStorage());
    const login = await sessionStore.read();
    if (
      login.lifecycleState !== 'active' ||
      !login.identity ||
      login.session?.id !== loginSessionId
    )
      return;
    const { userId, serverSessionId } = login.identity;
    const storage = new BrowserClientStorage();
    storage.bindSessionCache(login.session);
    try {
      await storage.openExistingForUser(String(userId));
      const current = async () =>
        (await currentLogin(sessionStore, login)) && storage.ready();
      if (!(await current())) return;
      const request = async (
        stream: 'thread' | 'state',
        path: string,
        options: RequestInit = {},
      ) => {
        if (!(await current())) throw new Error('notification account expired');
        const response = await fetch(API_PREFIX + path, {
          ...options,
          credentials: 'same-origin',
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok)
          throw new Error(`${stream} feed HTTP ${response.status}`);
        if (!(await current())) throw new Error('notification account expired');
        return response.json();
      };
      const copy = worker
        ? threadNotificationCopy(
            (await worker.preferences.get<string>('language')) ??
              worker.navigator.language,
          )
        : undefined;
      await worker?.capturePages();
      const notifications: NotificationDescriptor[] = [];
      const failures: Error[] = [];
      // State heads precede thread projection when both streams are requested.
      for (const target of targets.filter(
        (target) => target.stream === 'state',
      )) {
        const before = worker ? await storage.readAccountState() : undefined;
        const result = await syncPushState(storage, target.feedId, (body) => {
          const params = new URLSearchParams(
            Object.entries(body).map(([key, value]) => [key, String(value)]),
          );
          return request('state', '/user/state-feed?' + params);
        });
        await advanceNotificationSince(result.cursor, 'state');
        if (result.error !== undefined)
          failures.push(
            new Error('State feed synchronization did not complete', {
              cause: result.error,
            }),
          );
        if (worker && copy && before) {
          const after = await storage.readAccountState();
          if (friendRequestNotificationChanged(before, after)) {
            const descriptor = friendRequestNotification(
              after,
              await requestNotificationSettings(worker.preferences, copy.lang),
            );
            descriptor.silent ||=
              BigInt(after.intentRequestEndId ?? '0') <=
              BigInt(before.intentRequestEndId ?? '0');
            notifications.push(descriptor);
          }
        }
        commit({
          type: SOMS_NOTIF_MSG.STATE_COMMITTED,
          loginSessionId,
          userId,
          feedId: result.cursor,
        });
      }
      const requestThreads: Parameters<typeof syncThreadFeed>[2] = (body) =>
        request('thread', '/thread-feed', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const committed: Parameters<typeof syncThreadFeed>[3] = (feedId, heads) =>
        commit({
          type: SOMS_NOTIF_MSG.THREAD_COMMITTED,
          loginSessionId,
          userId,
          feedId,
          ...(heads && { heads }),
        });
      for (const target of targets.filter(
        (target) => target.stream === 'thread',
      )) {
        let result;
        if (worker && copy) {
          result = await syncPushThreads(
            storage,
            userId,
            target.feedId,
            requestThreads,
            worker.preferences,
            copy,
            committed,
          );
          notifications.push(...result.notifications);
          if (result.consumed) await advanceNotificationSince(result.cursor);
        } else {
          result = await syncThreadFeed(
            storage,
            target.feedId,
            requestThreads,
            committed,
          );
          if (result.states.length)
            await advanceNotificationSince(result.cursor);
        }
        if (result.error !== undefined)
          failures.push(
            new Error('Thread feed synchronization did not complete', {
              cause: result.error,
            }),
          );
      }
      await worker?.publish(notifications, serverSessionId);
      if (failures.length)
        throw new AggregateError(failures, 'Feed synchronization incomplete');
    } finally {
      await storage.close();
    }
  });
}
