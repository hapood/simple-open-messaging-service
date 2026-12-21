import type { NotificationIntent } from '../../../../shared/notification-opening';

/** Reply capability is local to the bridge call, not part of the wire payload. */
export type ThreadNavigationIntent = NotificationIntent;

export interface NotificationReply {
  isAvailable(): boolean;
  consumed(): void | Promise<void>;
}

export function validThreadNavigationId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 2147483647
  );
}
