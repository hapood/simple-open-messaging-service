import { parseNotificationTarget, type NotificationTarget } from './notification-target';

/** Platform-neutral notification identity. The local login UUID is captured at posting. */
export type NotificationIntent = NotificationOpening & {
  loginSessionId: string;
  notificationId: string;
};

export function parseNotificationIntent(value: unknown): NotificationIntent | null {
  const opening = parseNotificationOpening(value);
  if (!opening || !value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  const loginSessionId = data['loginSessionId'];
  const notificationId = data['notificationId'];
  if (typeof loginSessionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(loginSessionId) ||
      typeof notificationId !== 'string' || !notificationId.trim()) return null;
  // Notification identifiers are opaque OS coordinates, not a second login UUID.
  return { ...opening, loginSessionId, notificationId };
}

/** A message card carries a refresh ceiling, independently of its stable card identity. */
export type NotificationOpening =
  | { target: Extract<NotificationTarget, { kind: 'thread' }>; latestSeq: number }
  | { target: Exclude<NotificationTarget, { kind: 'thread' }>; latestSeq?: never };

export function parseNotificationOpening(value: unknown): NotificationOpening | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as { target?: unknown; latestSeq?: unknown };
  const target = parseNotificationTarget(data.target);
  if (!target) return null;
  if (target.kind !== 'thread') return { target };
  if (typeof data.latestSeq !== 'number' || !Number.isSafeInteger(data.latestSeq) || data.latestSeq < 0 || data.latestSeq > 2147483647) return null;
  return { target, latestSeq: data.latestSeq };
}
