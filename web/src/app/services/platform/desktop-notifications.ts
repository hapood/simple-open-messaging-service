export type DesktopNotificationPermission =
  | 'unsupported'
  | 'notDetermined'
  | 'denied'
  | 'authorized'
  | 'provisional'
  | 'unknown';

/** OS settings only; Rust owns notification presentation and authorization decisions. */
export interface PlatformDesktopNotifications {
  permission(): Promise<DesktopNotificationPermission>;
  requestPermission(): Promise<DesktopNotificationPermission>;
  openSettings(): Promise<void>;
}
