import { assertThreadAuthor } from '../../../../shared/thread-author';
import type { CommittedThreadFeed } from './committed-feed-contract';
import { parseNotificationTarget, type NotificationTarget } from '../../../../shared/notification-target';
import { parseNotificationIntent, type NotificationIntent } from '../../../../shared/notification-opening';

/** Shared, validated Push Service Worker -> page protocol. */
export const SOMS_NOTIF_MSG = {
  SYNC: 'soms-feed-sync',
  TARGET_CHANGED: 'soms-notification-target-changed',
  HOME_INITIALIZE: 'soms-notification-home-initialize',
  RESET: 'soms-notification-reset',
  OPEN: 'soms-notif-open',
  FOCUSED_THREAD: 'soms-focused-thread',
  THREAD_COMMITTED: 'soms-thread-feed-committed',
  STATE_COMMITTED: 'soms-state-feed-committed',
  PUSH_STATE: 'soms-push-state',
  PUSH_ENABLE: 'soms-push-enable',
} as const;

export type FeedTarget =
  | { stream: 'thread'; feedId: number }
  | { stream: 'state'; feedId: number };

export type NotificationCommand =
  | { type: typeof SOMS_NOTIF_MSG.RESET }
  | { type: typeof SOMS_NOTIF_MSG.HOME_INITIALIZE; loginSessionId: string }
  | { type: typeof SOMS_NOTIF_MSG.TARGET_CHANGED; loginSessionId: string; target: NotificationTarget }
  | { type: typeof SOMS_NOTIF_MSG.SYNC; loginSessionId: string;
      targets: FeedTarget[] }
  | { type: typeof SOMS_NOTIF_MSG.PUSH_STATE; sessionId: number;
      push: { token: string } | null }
  | { type: typeof SOMS_NOTIF_MSG.PUSH_ENABLE };

/** Validate external messages once; business branches consume required fields. */
export function parseNotificationCommand(value: unknown): NotificationCommand | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const message = value as Record<string, unknown>;
  const type = message['type'];
  if (type === SOMS_NOTIF_MSG.RESET) return { type };
  if (type === SOMS_NOTIF_MSG.PUSH_ENABLE) return { type };
  if (type === SOMS_NOTIF_MSG.PUSH_STATE) {
    const rawSessionId = message['sessionId'];
    if (
      !Number.isSafeInteger(rawSessionId) ||
      (rawSessionId as number) <= 0
    )
      return null;
    const sessionId = rawSessionId as number;
    const push = message['push'] as Record<string, unknown> | null | undefined;
    if (push === null || push === undefined) return { type, sessionId, push: null };
    if (
      typeof push !== 'object' ||
      Array.isArray(push) ||
      typeof push['token'] !== 'string'
    )
      return null;
    return { type, sessionId, push: { token: push['token'] as string } };
  }
  const loginSessionId = message['loginSessionId'];
  if (typeof loginSessionId !== 'string' || !loginSessionId) return null;
  if (type === SOMS_NOTIF_MSG.HOME_INITIALIZE) return { type, loginSessionId };
  if (type === SOMS_NOTIF_MSG.TARGET_CHANGED) {
    const target = parseNotificationTarget(message['target']);
    return target ? { type, loginSessionId, target } : null;
  }
  if (type === SOMS_NOTIF_MSG.SYNC) {
    const values = message['targets'];
    if (!Array.isArray(values) || values.length === 0) return null;
    const targets: FeedTarget[] = [];
    for (const value of values) {
      if (!value || typeof value !== 'object') return null;
      const { stream, feedId } = value;
      if ((stream !== 'thread' && stream !== 'state') || !coordinate(feedId, 0)) return null;
      targets.push({ stream, feedId });
    }
    return { type, loginSessionId, targets };
  }
  return null;
}

export type SwNotifMessage =
  | { type: typeof SOMS_NOTIF_MSG.FOCUSED_THREAD; loginSessionId: string }
  | (NotificationIntent & {
      type: typeof SOMS_NOTIF_MSG.OPEN;
    })
  | (CommittedThreadFeed & {
      type: typeof SOMS_NOTIF_MSG.THREAD_COMMITTED;
      loginSessionId: string;
    })
  | {
      type: typeof SOMS_NOTIF_MSG.STATE_COMMITTED;
      loginSessionId: string;
      feedId: number;
    };

const coordinate = (value: unknown, minimum: number): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= minimum &&
  value <= 2147483647;

export function parseSwNotifMessage(value: unknown): SwNotifMessage | null {
  if (!value || typeof value !== 'object') return null;
  const message = value as Record<string, unknown>;
  if (message['type'] === SOMS_NOTIF_MSG.FOCUSED_THREAD) {
    const loginSessionId = message['loginSessionId'];
    return typeof loginSessionId === 'string' && loginSessionId.length > 0
      ? { type: SOMS_NOTIF_MSG.FOCUSED_THREAD, loginSessionId } : null;
  }
  if (message['type'] === SOMS_NOTIF_MSG.OPEN) {
    const intent = parseNotificationIntent(message);
    return intent ? { type: SOMS_NOTIF_MSG.OPEN, ...intent } : null;
  }
  if (
    (message['type'] === SOMS_NOTIF_MSG.THREAD_COMMITTED ||
      message['type'] === SOMS_NOTIF_MSG.STATE_COMMITTED) &&
    typeof message['loginSessionId'] === 'string' &&
    coordinate(message['feedId'], 0)
  ) {
    const type = message['type'];
    const loginSessionId = message['loginSessionId'];
    const feedId = message['feedId'];
    const heads = message['heads'];
    if (type === SOMS_NOTIF_MSG.STATE_COMMITTED)
      return heads === undefined ? { type, loginSessionId, feedId } : null;
    if (!Array.isArray(heads)) return null;
    let previous = 0;
    const latest = new Map<number, number>();
    for (const head of heads) {
      if (!head || !coordinate(head.threadId, 1) ||
          !coordinate(head.seq, (latest.get(head.threadId) ?? 0) + 1) ||
          !coordinate(head.threadFeedId, previous + 1) || head.threadFeedId > feedId) return null;
      try { assertThreadAuthor(head.seq, head.author); } catch { return null; }
      latest.set(head.threadId, head.seq);
      previous = head.threadFeedId;
    }
    return { type, loginSessionId, feedId, heads };
  }
  return null;
}
