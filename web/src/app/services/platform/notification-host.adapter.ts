import type { NotificationHost } from './notification-host';
import { tauriInvoke } from './internal/native-ipc';

export const nativeNotificationHost: NotificationHost = {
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
  refreshBadge: (sessionUuid, userId) =>
    tauriInvoke('desktop_badge_refresh', { sessionUuid, userId }),
};
