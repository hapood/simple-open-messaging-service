import { tauriInvoke } from './internal/native-ipc';
import type {
  DesktopNotificationPermission,
  PlatformDesktopNotifications,
} from './desktop-notifications';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

function permission(value: unknown): DesktopNotificationPermission {
  switch (value) {
    case 'unsupported':
    case 'notDetermined':
    case 'denied':
    case 'authorized':
    case 'provisional':
    case 'unknown':
      return value;
    default:
      return 'unknown';
  }
}

export const desktopNotifications: PlatformDesktopNotifications = {
  async permission() {
    return permission(
      await tauriInvoke<unknown>('desktop_notification_permission'),
    );
  },
  async requestPermission() {
    return permission(
      await tauriInvoke<unknown>('desktop_notification_request_permission'),
    );
  },
  async openSettings() {
    await tauriInvoke<void>('desktop_notification_open_settings');
  },
};

/** Non-desktop hosts must not fall back to browser permission or Android prompting. */
export const unsupportedDesktopNotifications: PlatformDesktopNotifications = {
  async permission() {
    throw new UnsupportedCapabilityError('desktopNotifications.permission');
  },
  async requestPermission() {
    throw new UnsupportedCapabilityError(
      'desktopNotifications.requestPermission',
    );
  },
  async openSettings() {
    throw new UnsupportedCapabilityError('desktopNotifications.openSettings');
  },
};
