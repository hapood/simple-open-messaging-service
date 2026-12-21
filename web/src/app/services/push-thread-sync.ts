import { BrowserClientStorage } from './browser-client-storage';
import {
  friendRequestNotification,
  groupRequestNotification,
  groupRequestNotificationChanged,
  requestNotificationSettings,
} from './request-notification';
import { namespaceDisplayDomain } from './profile-namespace-domain';
import { PreferenceStorage } from './preference-storage';
import { syncThreadFeed, type ThreadFeedSyncResult } from './thread-feed-sync';
import {
  attentionSnapshot,
  projectThreadAttention,
  threadNotificationChanged,
  threadNotificationAlerts,
  selectedThreadPreview,
} from '../../../../shared/thread-attention';
import {
  threadNotificationDescriptor,
  threadNotificationIcon,
} from './thread-notification';
import type { LocalThreadAttention } from '../../../../shared/thread-attention';
import type { NotificationDescriptor } from './notification-descriptor.model';

export interface PushThreadResult extends ThreadFeedSyncResult {
  userId: number;
  consumed: boolean;
  cursor: number;
  notifications: NotificationDescriptor[];
}

/** Background projection shares the normal feed drain, storage and server-owned unread projection. */
export async function syncPushThreads(
  storage: BrowserClientStorage,
  userId: number,
  target: number,
  request: Parameters<typeof syncThreadFeed>[2],
  preferences: Pick<PreferenceStorage, 'get'>,
  copy: Parameters<typeof threadNotificationDescriptor>[2],
  onCommitted: (feedId: number) => void,
): Promise<PushThreadResult> {
  const previous = new Map(
    (await storage.getThreadStates()).map((state) => [
      state.threadId,
      attentionSnapshot(state),
    ]),
  );
  const result = await syncThreadFeed(storage, target, request, onCommitted);
  const notifications: NotificationDescriptor[] = [];
  if (!result.states.length)
    return { ...result, consumed: false, userId, notifications };
  return {
    ...result,
    userId,
    consumed: true,
    notifications: await projectNotificationDelta(
      storage,
      userId,
      preferences,
      copy,
      result.states,
      previous,
    ),
  };
}

/** Delta selection is explicit and never falls back to a complete reconstruction. */
async function projectNotificationDelta(
  storage: BrowserClientStorage,
  userId: number,
  preferences: Pick<PreferenceStorage, 'get'>,
  copy: Parameters<typeof threadNotificationDescriptor>[2],
  delivered: readonly LocalThreadAttention[],
  previous: ReadonlyMap<number, ReturnType<typeof attentionSnapshot>>,
): Promise<NotificationDescriptor[]> {
  const current = new Map(
    (await storage.getThreadStates()).map((state) => [state.threadId, state]),
  );
  const selected = delivered.flatMap((item) => {
    const state = current.get(item.threadId);
    const snapshot = attentionSnapshot(state);
    const deliveredSnapshot = attentionSnapshot(item);
    return state &&
      snapshot &&
      deliveredSnapshot &&
      snapshot.threadFeedId === deliveredSnapshot.threadFeedId &&
      threadNotificationChanged(previous.get(state.threadId), snapshot)
      ? // The database deliberately retains only the latest preview. This round's
        // notification may use all delivered previews while retaining current read state.
        [{ ...state, previews: item.previews }]
      : [];
  });
  const requests = delivered.flatMap((item) => {
    const state = current.get(item.threadId);
    return state &&
      state.threadFeedId === item.threadFeedId &&
      groupRequestNotificationChanged(previous.get(state.threadId), state) &&
      (state.joinRequestReadFeedId >= 0 ||
        (previous.get(state.threadId)?.joinRequestReadFeedId ?? -1) >= 0)
      ? [state]
      : [];
  });
  const settings = await requestNotificationSettings(preferences, copy.lang);
  const rows = await storage.getThreads();
  const requestDescriptors = requests.flatMap((state) => {
    const row = rows.find((item) => item.threadId === state.threadId);
    if (!row) return [];
    const descriptor = groupRequestNotification(
      state,
      state.alias || row.profile.name || row.account,
      settings,
      row.muted,
    );
    const before = previous.get(state.threadId);
    descriptor.silent ||=
      !before || state.joinRequestEndFeedId <= before.joinRequestEndFeedId;
    return [descriptor];
  });
  const messages = await projectNotificationThreads(
    storage,
    userId,
    preferences,
    copy,
    selected,
  );
  for (const descriptor of messages) {
    const threadId = (descriptor.data.target as { threadId: number }).threadId;
    const state = current.get(threadId)!;
    descriptor.silent ||=
      !threadNotificationAlerts(previous.get(threadId), state, 'live') ||
      (selectedThreadPreview(state)?.seq ?? 0) <= state.localReadSeq;
  }
  return [...messages, ...requestDescriptors];
}

/** Project the current local target for a silent upsert or removal. */
export async function projectNotificationTarget(
  storage: BrowserClientStorage,
  userId: number,
  target: import('../../../../shared/notification-target').NotificationTarget,
  preferences: Pick<PreferenceStorage, 'get'>,
  copy: Parameters<typeof threadNotificationDescriptor>[2],
): Promise<NotificationDescriptor | null> {
  let descriptor: NotificationDescriptor | undefined;
  if (target.kind === 'friend-requests') {
    descriptor = friendRequestNotification(
      await storage.readAccountState(),
      await requestNotificationSettings(preferences, copy.lang),
    );
  } else {
    const state = (await storage.getThreadStates()).find(row => row.threadId === target.threadId);
    if (!state) return null;
    if (target.kind === 'thread') {
      [descriptor] = await projectNotificationThreads(storage, userId, preferences, copy, [state]);
    } else {
      const row = (await storage.getThreads()).find(row => row.threadId === target.threadId);
      if (!row) return null;
      descriptor = groupRequestNotification(state, state.alias || row.profile.name || row.account,
        await requestNotificationSettings(preferences, copy.lang), row.muted);
    }
  }
  return descriptor ? { ...descriptor, silent: true } : null;
}

/** Shared content projection; selection belongs to the explicit callers above. */
async function projectNotificationThreads(
  storage: BrowserClientStorage,
  userId: number,
  preferences: Pick<PreferenceStorage, 'get'>,
  copy: Parameters<typeof threadNotificationDescriptor>[2],
  states: readonly LocalThreadAttention[],
): Promise<NotificationDescriptor[]> {
  const notifications: NotificationDescriptor[] = [];
  const [rows, enabled, sound, mode] = await Promise.all([
    storage.getThreads(),
    preferences.get<boolean>('notificationEnabled'),
    preferences.get<boolean>('notificationSound'),
    preferences.get<string>('notificationPreviewMode'),
  ]);
  for (const state of states) {
    const snapshot = attentionSnapshot(state);
    if (!snapshot) continue;
    const projection = projectThreadAttention(state);
    // A concurrently deleted local conversation must not produce a fabricated notification.
    const item = rows.find((row) => row.threadId === state.threadId);
    if (!item) continue;
    const [binding] = await storage.getProfileNamespaceBindings([
      {
        publisherNamespaceId: 0,
        profileNamespaceId: item.publisherNamespaceId,
      },
    ]);
    const preview = selectedThreadPreview(snapshot);
    let senderName: string | undefined;
    if (item.type === 'GROUP' && preview?.status === 'LIVE') {
      const sender = preview.sender;
      const profile =
        sender.profileRev > 0
          ? await storage.getProfile({
              publisherNamespaceId: item.publisherNamespaceId,
              lookup: 'ACCOUNT_PROFILE',
              target: {
                profileNamespaceId: sender.profileNamespaceId,
                account: sender.account,
                rev: sender.profileRev,
              },
            })
          : undefined;
      const [senderBinding] = await storage.getProfileNamespaceBindings([
        {
          publisherNamespaceId: item.publisherNamespaceId,
          profileNamespaceId: sender.profileNamespaceId,
        },
      ]);
      const domain = senderBinding
        ? namespaceDisplayDomain(senderBinding)
        : null;
      senderName =
        profile?.name ||
        (domain ? `${sender.account}@${domain}` : sender.account);
    }
    const descriptor = threadNotificationDescriptor(
      {
        item: {
          ...item,
          lastReadSeq: projection.lastReadSeq,
          unreadCount: projection.unreadCount,
        },
        state: snapshot,
        senderName,
      },
      mode === 'private' ? 'private' : 'message',
      copy,
      binding ? namespaceDisplayDomain(binding) : null,
    );
    descriptor.silent = !!descriptor.silent || sound === false;
    if (enabled !== false) {
      if (descriptor.count !== 0)
        descriptor.icon = await threadNotificationIcon(storage, item);
      notifications.push(descriptor);
    }
  }
  return notifications;
}
