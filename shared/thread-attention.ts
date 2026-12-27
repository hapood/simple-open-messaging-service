import type { MessagePreviewPresentation } from './message-preview.js';
import {
  isThreadStateSnapshot,
  type ThreadStateSnapshot,
} from './thread-state.js';
import { assertThreadAuthor, type ThreadAuthor } from './thread-author.js';

/** Complete conversation facts with independent synchronization and display coordinates. */
export interface ThreadFeedSnapshot extends ThreadStateSnapshot {
  threadFeedId: number;
  threadOrderId: number;
  muted: boolean;
  pinned: boolean;
  /** Server-owned Unix milliseconds, null when not pinned. */
  pinnedAt: number | null;
  threadId: number;
  /** Private label owned by this account. Null restores the canonical name. */
  alias: string | null;
  profileRev: number;
  messageEndSeq: number;
  /** Transient wire author of messageEndSeq; required when messageEndSeq > 0, omitted at 0, not persisted. */
  author?: ThreadAuthor;
  /** Latest join-application projection coordinate for this manager. */
  joinRequestEndFeedId: number;
  /** -1 for non-managers; otherwise the consumed join-application coordinate. */
  joinRequestReadFeedId: number;
  /** Latest group-invitation projection coordinate for this manager. */
  groupInviteEndFeedId: number;
  lastReadSeq: number;
  /** Account-local acknowledgement in the group-meta coordinate space. */
  announcementReadFeedId: number;
  unreadCount: number;
  /** Sync always requests both arrays. A self send advances only the first. */
  previews: ThreadPreview[];
  notificationPreviews: ThreadPreview[];
}

export interface ThreadPreview {
  seq: number;
  createdAt: string;
  sender: {
    account: string;
    profileNamespaceId: number;
    profileRev: number;
  };
  status: 'LIVE' | 'USER_RETRACTION' | 'MODERATION_REMOVAL';
  presentation?: MessagePreviewPresentation;
}

/** A committed feed snapshot plus the independent local read position. */
export type LocalThreadAttention = ThreadFeedSnapshot & {
  localReadSeq: number;
};

/** Extract the wire snapshot only when needed for notification comparison. */
export function attentionSnapshot(
  state: LocalThreadAttention | undefined,
): ThreadFeedSnapshot | null {
  if (!state) return null;
  const { localReadSeq: _localReadSeq, ...snapshot } = state;
  return snapshot;
}

const INT32_MAX = 2_147_483_647;

function coordinate(value: number, name: string, minimum = 0): void {
  if (!Number.isInteger(value) || value < minimum || value > INT32_MAX)
    throw new Error(`Invalid attention ${name}`);
}

/** Never replace an established display position with a remote read position. */
export function mergeThreadAttention(
  current: LocalThreadAttention | undefined,
  incoming: ThreadFeedSnapshot,
): LocalThreadAttention {
  if (!isThreadStateSnapshot(incoming))
    throw new Error('Invalid thread structure');
  if (incoming.alias !== null && typeof incoming.alias !== 'string')
    throw new Error('Invalid thread alias');
  coordinate(incoming.threadId, 'threadId', 1);
  coordinate(incoming.threadFeedId, 'feed ID', 1);
  coordinate(incoming.threadOrderId, 'order ID', 1);
  if (incoming.threadOrderId > incoming.threadFeedId ||
      typeof incoming.muted !== 'boolean' || typeof incoming.pinned !== 'boolean' ||
      (incoming.pinned
        ? !Number.isSafeInteger(incoming.pinnedAt) || incoming.pinnedAt! < 0
        : incoming.pinnedAt !== null))
    throw new Error('Invalid thread preferences or order');
  coordinate(incoming.profileRev, 'profile revision');
  coordinate(incoming.messageEndSeq, 'message end');
  if (incoming.author !== undefined)
    assertThreadAuthor(incoming.messageEndSeq, incoming.author);
  coordinate(incoming.joinRequestEndFeedId, 'join request end');
  coordinate(incoming.joinRequestReadFeedId, 'join request read', -1);
  coordinate(incoming.groupInviteEndFeedId, 'group invite end');
  if (incoming.joinRequestReadFeedId > incoming.joinRequestEndFeedId)
    throw new Error('Invalid attention join request read position');
  coordinate(incoming.lastReadSeq, 'server read position');
  coordinate(incoming.announcementReadFeedId, 'announcement read position');
  decodeUnreadCount(incoming.unreadCount);
  if (!Array.isArray(incoming.previews) || !Array.isArray(incoming.notificationPreviews))
    throw new Error('Thread sync requires conversation and notification previews');
  if (current && current.threadId !== incoming.threadId)
    throw new Error('Attention snapshot belongs to another thread');
  if (current && incoming.threadFeedId <= current.threadFeedId) return current;
  return {
    ...incoming,
    // A newer server read position is authoritative and catches the local
    // viewport up. A locally advanced viewport remains ahead until the
    // server catches up; neither position is capped here.
    localReadSeq: Math.max(
      current?.localReadSeq ?? incoming.lastReadSeq,
      incoming.lastReadSeq,
    ),
  };
}

/** Stable viewport progress is monotonic locally, independently of server rollback. */
export function advanceLocalAttentionRead(
  current: LocalThreadAttention,
  seq: number,
): LocalThreadAttention {
  coordinate(seq, 'local read position');
  if (seq <= current.localReadSeq) return current;
  return {
    ...current,
    localReadSeq: seq,
  };
}

/** Decode the only valid wire sentinel before presentation or aggregation. */
export type UnreadState =
  | { kind: 'syncing' }
  | { kind: 'known'; count: number };

export function decodeUnreadCount(count: number): UnreadState {
  coordinate(count, 'unread count', -1);
  return count === -1 ? { kind: 'syncing' } : { kind: 'known', count };
}

/** Viewport progress never changes the server-owned count. */
export function projectThreadAttention(current: LocalThreadAttention) {
  decodeUnreadCount(current.unreadCount);
  return {
    threadId: current.threadId,
    threadFeedId: current.threadFeedId,
    lastReadSeq: Math.max(current.lastReadSeq, current.localReadSeq),
    unreadCount: current.unreadCount,
  };
}

/** Confirmed private label, delivered by a successful mutation or a committed feed page. */
export type ThreadAliasApplied = Pick<
  ThreadFeedSnapshot,
  'threadId' | 'threadFeedId' | 'alias'
>;

/** Reconcile only preview/completeness transitions and card removal, not each history page. */
export function threadNotificationChanged(
  previous: ThreadFeedSnapshot | null | undefined,
  next: ThreadFeedSnapshot,
): boolean {
  return (
    !previous ||
    previous.blocked !== next.blocked ||
    (previous.unreadCount !== 0 && next.unreadCount === 0) ||
    (previous.unreadCount === -1 && next.unreadCount >= 0) ||
    JSON.stringify(selectedNotificationPreview(previous)) !==
      JSON.stringify(selectedNotificationPreview(next))
  );
}

export function selectedThreadPreview(
  state: Pick<ThreadFeedSnapshot, 'previews'>,
) {
  return latestPreview(state.previews);
}

export function selectedNotificationPreview(
  state: Pick<ThreadFeedSnapshot, 'notificationPreviews'>,
) {
  return latestPreview(state.notificationPreviews);
}

function latestPreview(previews: readonly ThreadPreview[]) {
  return previews.reduce<ThreadPreview | undefined>(
    (latest, preview) =>
      !latest || preview.seq > latest.seq ? preview : latest,
    undefined,
  );
}

/** Conservative alert admission, not proof of live-source provenance. Feed delivery
 * alone cannot distinguish a previously unknown historical tail from a live message.
 * Recovery completion and below-head fills never alert. The caller supplies its
 * live-consumption or reconstruction context: an absent prior row can also be a
 * genuinely new incoming conversation, so absence alone must not suppress it. */
export function threadNotificationAlerts(
  previous: ThreadFeedSnapshot | null | undefined,
  next: ThreadFeedSnapshot,
  context: 'live' | 'reconstruction',
): boolean {
  const preview = selectedNotificationPreview(next);
  return (
    context === 'live' &&
    previous?.unreadCount !== -1 &&
    next.unreadCount > 0 &&
    !next.blocked &&
    preview?.status === 'LIVE' &&
    preview.seq > (previous?.messageEndSeq ?? 0) &&
    preview.seq > next.lastReadSeq
  );
}
