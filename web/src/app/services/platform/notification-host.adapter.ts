import type { NotificationHost } from './notification-host';
import { listenEvent, tauriInvoke } from './internal/native-ipc';

export const nativeNotificationHost: NotificationHost = {
  answerFocusQueries: resolve => listenEvent<{requestId: string; sessionUuid: string}>(
    'notification-focus-query', ({ payload }) => {
      const { requestId, sessionUuid } = payload;
      if (typeof requestId !== 'string' || !requestId || typeof sessionUuid !== 'string' || !sessionUuid) return;
      const threadId = resolve(sessionUuid);
      if (threadId === undefined) return;
      void tauriInvoke('notification_focus_reply', { requestId, sessionUuid, threadId })
        .catch(error => console.warn('[notification] focus reply failed', error));
    },
  ),
  attachClicks: () => tauriInvoke('notification_click_attached'),
  consumeClick: (loginSessionId, notificationId) =>
    tauriInvoke('notification_click_consumed', {
      loginSessionId,
      notificationId,
    }),
  homeReady: (loginSessionId) =>
    tauriInvoke('notification_home_ready', { loginSessionId }),
  homeReleased: (loginSessionId) =>
    tauriInvoke('notification_home_released', { loginSessionId }),
  refreshBadge: (sessionUuid: string) => tauriInvoke('desktop_badge_refresh', { sessionUuid }),
};
