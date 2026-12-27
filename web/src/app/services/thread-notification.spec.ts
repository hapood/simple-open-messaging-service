import { threadNotificationCopy } from './thread-notification-copy';
import {
  threadNotificationChanged,
  type ThreadFeedSnapshot,
} from '../../../../shared/thread-attention';
import { createP2PConversation, createGroupConversation } from './model';
import {
  threadNotificationDescriptor,
  type ThreadNotificationUpdate,
} from './thread-notification';

describe('thread notification presentation', () => {
  it('refreshes on both blocking and unblocking', () => {
    const previous = {
      ...update().state,
      blocked: false,
    } as ThreadFeedSnapshot;
    const blocked = {
      ...previous,
      blocked: true,
      threadFeedId: previous.threadFeedId + 1,
    };
    expect(threadNotificationChanged(previous, blocked)).toBe(true);
    expect(
      threadNotificationChanged(blocked, {
        ...blocked,
        blocked: false,
        threadFeedId: blocked.threadFeedId + 1,
      }),
    ).toBe(true);
  });

  const copy = threadNotificationCopy('en');
  function update(): ThreadNotificationUpdate {
    return {
      item: createP2PConversation({
        threadId: 7,
        account: 'peer',
        publisherNamespaceId: 0,
        profileRev: 1,
        unreadCount: 101,
        messageEndSeq: 10,
        lastReadSeq: 3,
        profile: { name: 'Peer', bio: '', avatarDigest: null },
      }),
      state: {
        threadId: 7,
        threadFeedId: 9,
        messageEndSeq: 8,
        alias: null,
        profileRev: 0,
        joinRequestEndFeedId: 0,
        joinRequestReadFeedId: -1,
        groupInviteEndFeedId: 0,
        lastReadSeq: 1,
        unreadCount: 103,
        previews: [
          {
            seq: 10,
            createdAt: '2026-09-09T00:00:00Z',
            sender: { account: 'self', profileNamespaceId: 0, profileRev: 1 },
            status: 'LIVE',
            presentation: { kind: 'text', text: 'My reply' },
          },
        ],
        notificationPreviews: [
          {
            seq: 6,
            createdAt: '2026-09-09T00:00:00Z',
            sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
            status: 'USER_RETRACTION',
          },
          {
            seq: 8,
            createdAt: '2026-09-09T00:00:00Z',
            sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
            status: 'MODERATION_REMOVAL',
          },
        ],
      },
    };
  }
  it('uses the feed alias regardless of stale conversation cache and falls back to profiles', () => {
    const value = update();
    value.item.alias = 'Stale cache';
    value.state.alias = 'Current label';
    expect(threadNotificationDescriptor(value, 'message', copy).title).toBe(
      'Current label',
    );
    value.state.alias = null;
    expect(threadNotificationDescriptor(value, 'message', copy).title).toBe(
      'Peer',
    );
    value.item = createGroupConversation({
      threadId: 7,
      account: '!group',
      publisherNamespaceId: 0,
      profileRev: 0,
      profile: { name: 'Group profile', bio: '', avatarDigest: null },
      alias: 'Stale group label',
    });
    value.state.alias = 'My group';
    expect(threadNotificationDescriptor(value, 'message', copy).title).toBe(
      'My group',
    );
    value.state.alias = null;
    expect(threadNotificationDescriptor(value, 'message', copy).title).toBe(
      'Group profile',
    );
  });

  it('uses the resolved domain in the address fallback without storing it on the peer', () => {
    const value = update();
    if (value.item.type !== 'P2P') throw new Error('expected P2P fixture');
    value.item.profile.name = '';
    expect(
      threadNotificationDescriptor(value, 'message', copy, 'alpha.test').title,
    ).toBe('peer@alpha.test');
    expect(threadNotificationDescriptor(value, 'message', copy).title).toBe(
      'peer',
    );
  });

  it('uses projected count, latest sequence and the moderation reason', () => {
    expect(
      threadNotificationDescriptor(update(), 'message', copy),
    ).toMatchObject({
      count: 101,
      body: '101 unread',
      data: { target: { kind: 'thread', threadId: 7 }, latestSeq: 10 },
    });
  });
  it('distinguishes retraction and hides message content in private mode', () => {
    const value = update();
    value.state.notificationPreviews.pop();
    expect(threadNotificationDescriptor(value, 'message', copy).body).toBe(
      '101 unread',
    );
    expect(threadNotificationDescriptor(value, 'private', copy).body).toBe(
      'New message',
    );
  });
  it('never falls back to a list preview for a notification', () => {
    const value = update();
    value.state.notificationPreviews = [];
    expect(threadNotificationDescriptor(value, 'message', copy).body).toBe(
      '101 unread',
    );
  });
  it('uses only the maximum selected notification preview', () => {
    const value = update();
    value.item.lastReadSeq = 0;
    value.state.notificationPreviews = [6, 7, 8].map((seq) => ({
      seq,
      createdAt: '2026-09-09T00:00:00Z',
      sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
      status: 'LIVE' as const,
      presentation: { kind: 'text' as const, text: String(seq) },
    }));
    expect(threadNotificationDescriptor(value, 'message', copy).body).toBe('8');
  });
  it('truncates at the local read position and clears blocked threads', () => {
    const value = update();
    value.item.lastReadSeq = 8;
    value.item.blocked = true;
    expect(threadNotificationDescriptor(value, 'message', copy)).toMatchObject({
      count: 0,
      body: '101 unread',
      data: { latestSeq: 10 },
    });
  });
  it('represents syncing explicitly and retains zero as the removal command', () => {
    const value = update();
    value.item.unreadCount = -1;
    expect(threadNotificationDescriptor(value, 'message', copy)).toMatchObject({
      count: -1,
      body: copy.syncing,
    });
    value.item.unreadCount = 0;
    expect(threadNotificationDescriptor(value, 'message', copy).count).toBe(0);
  });
  it('localizes structured media without interpreting literal marker text', () => {
    const value = update();
    const base = value.state.notificationPreviews[1];
    value.state.notificationPreviews = [
      {
        ...base,
        status: 'LIVE',
        presentation: { kind: 'text', text: '[Photo]' },
      },
    ];
    expect(
      threadNotificationDescriptor(
        value,
        'message',
        threadNotificationCopy('zh'),
      ).body,
    ).toBe('[Photo]');
    value.state.notificationPreviews[0].presentation = { kind: 'photo' };
    expect(
      threadNotificationDescriptor(
        value,
        'message',
        threadNotificationCopy('zh'),
      ).body,
    ).not.toBe('[Photo]');
  });
});
