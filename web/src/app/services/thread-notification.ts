import type { ConversationItem } from './model';
import {
  decodeUnreadCount,
  selectedNotificationPreview,
  type ThreadFeedSnapshot,
} from '../../../../shared/thread-attention';
import type { MessagePreviewKind } from '../../../../shared/message-preview';
import type { NotificationDescriptor } from './notification-descriptor.model';
import type { ClientStorage } from './client-storage';
import { avatarBlobDataUrl } from './profile-avatar-bytes';
import { homeProfileDemand } from './profile-demand';

export async function threadNotificationIcon(
  storage: Pick<ClientStorage, 'getProfile' | 'getProfileAvatarBlob'>,
  item: ConversationItem,
): Promise<string> {
  if (item.profileRev < 1) return '/icons/icon-192.png';
  const profile = await storage.getProfile(
    homeProfileDemand(item.account, item.publisherNamespaceId, item.profileRev),
  );
  const blob = profile?.avatarDigest
    ? await storage.getProfileAvatarBlob(profile.avatarDigest)
    : undefined;
  return blob ? avatarBlobDataUrl(blob) : '/icons/icon-192.png';
}

export interface ThreadNotificationUpdate {
  item: ConversationItem;
  state: Pick<
    ThreadFeedSnapshot,
    'threadFeedId' | 'notificationPreviews' | 'lastReadSeq' | 'alias'
  > &
    Partial<ThreadFeedSnapshot>;
  senderName?: string;
}

export interface ThreadNotificationCopy {
  lang: string;
  privateBody: string;
  retracted: string;
  removed: string;
  syncing: string;
  unread: string;
  previews: Record<Exclude<MessagePreviewKind, 'text'>, string>;
}

export function threadNotificationDescriptor(
  { item, state, senderName }: ThreadNotificationUpdate,
  previewMode: 'message' | 'private',
  copy: ThreadNotificationCopy,
  displayDomain: string | null = null,
): NotificationDescriptor {
  const unread = decodeUnreadCount(item.unreadCount);
  const preview = selectedNotificationPreview(state);
  const valid = preview?.status === 'LIVE' ? preview.presentation : undefined;
  let text =
    unread.kind === 'syncing'
      ? copy.syncing
      : valid
        ? valid.kind === 'text'
          ? (valid.text ?? '')
          : copy.previews[valid.kind].replace(
              '{{count}}',
              String(valid.count ?? 0),
            )
        : copy.unread.replace('{{count}}', String(unread.count));
  if (
    unread.kind === 'known' &&
    valid &&
    valid.kind !== 'system' &&
    item.type === 'GROUP'
  )
    text = `${senderName ?? preview!.sender.account}: ${text}`;
  return {
    kind: 'thread-message',
    title:
      state.alias ||
      item.profile.name ||
      (displayDomain ? `${item.account}@${displayDomain}` : item.account),
    body:
      unread.kind === 'syncing'
        ? copy.syncing
        : previewMode === 'private'
          ? copy.privateBody
          : text,
    count: item.blocked ? 0 : item.unreadCount,
    lang: copy.lang,
    icon: '/icons/icon-192.png',
    silent: item.muted,
    previewMode,
    data: {
      target: { kind: 'thread', threadId: item.threadId },
      latestSeq: item.messageEndSeq,
    },
  };
}
