import { describe, expect, it } from 'vitest';
import {
  advanceLocalAttentionRead,
  decodeUnreadCount,
  mergeThreadAttention,
  projectThreadAttention,
  threadNotificationChanged,
  threadNotificationAlerts,
  type ThreadFeedSnapshot,
} from './thread-attention.js';

const snapshot: ThreadFeedSnapshot = {
  type: 'P2P',
  publisherNamespaceId: 0,
  selfMentionNamespaceId: null,
  profileAccount: 'peer',
  profileRev: 0,
  conversationState: 'ACTIVE',
  blocked: false,
  role: null,
  threadId: 7,
  threadFeedId: 1,
  messageEndSeq: 200,
  tombstoneEndSeq: 0,
  alias: null,
  groupMetaFeedEndId: null,
  joinRequestEndFeedId: 0,
  joinRequestReadFeedId: -1,
  groupInviteEndFeedId: 0,
  announcementReadFeedId: 0,
  lastReadSeq: 100,
  unreadCount: 8,
};

describe('server-owned gap-aware attention', () => {
  it('accepts only the syncing sentinel or exact nonnegative integer counts', () => {
    expect(decodeUnreadCount(-1)).toEqual({ kind: 'syncing' });
    expect(decodeUnreadCount(10000)).toEqual({ kind: 'known', count: 10000 });
    for (const count of [-2, -0.5, NaN, Infinity, 2147483648])
      expect(() =>
        mergeThreadAttention(undefined, { ...snapshot, unreadCount: count }),
      ).toThrow();
  });
  it('preserves local progress without optimistic arithmetic, including unknown counts', () => {
    for (const unreadCount of [-1, 0, 8, 10000]) {
      const state = advanceLocalAttentionRead(
        mergeThreadAttention(undefined, { ...snapshot, unreadCount }),
        250,
      );
      expect(projectThreadAttention(state)).toMatchObject({
        unreadCount,
        lastReadSeq: 250,
      });
      const next = mergeThreadAttention(state, {
        ...snapshot,
        unreadCount,
        threadFeedId: 2,
        lastReadSeq: 240,
      });
      expect(next.localReadSeq).toBe(250);
      expect(projectThreadAttention(next).unreadCount).toBe(unreadCount);
    }
  });
  it('rejects stale snapshots even at the same content head', () => {
    const state = mergeThreadAttention(undefined, {
      ...snapshot,
      threadFeedId: 3,
      unreadCount: -1,
    });
    expect(mergeThreadAttention(state, snapshot)).toBe(state);
    expect(
      mergeThreadAttention(state, { ...snapshot, threadFeedId: 4 }).unreadCount,
    ).toBe(8);
  });
  it('does not reconcile every count change but reconciles syncing transitions and zero removal', () => {
    expect(
      threadNotificationChanged(snapshot, { ...snapshot, unreadCount: 9 }),
    ).toBe(false);
    expect(
      threadNotificationChanged(snapshot, { ...snapshot, unreadCount: -1 }),
    ).toBe(false);
    expect(
      threadNotificationChanged({ ...snapshot, unreadCount: -1 }, snapshot),
    ).toBe(true);
    expect(
      threadNotificationChanged(snapshot, { ...snapshot, unreadCount: 0 }),
    ).toBe(true);
    expect(
      threadNotificationAlerts(
        { ...snapshot, unreadCount: -1 },
        snapshot,
        'live',
      ),
    ).toBe(false);
  });
  it('reconciles preview invalidation without choosing an older preview or alerting', () => {
    const preview = {
      seq: 200,
      createdAt: '2026-01-01',
      sender: { account: 'peer', profileNamespaceId: 0, profileRev: 1 },
      status: 'LIVE' as const,
      presentation: { kind: 'text' as const, text: 'hello' },
    };
    const before = { ...snapshot, previews: [preview] };
    const next = {
      ...before,
      previews: [
        {
          ...preview,
          status: 'USER_RETRACTION' as const,
          presentation: undefined,
        },
      ],
    };
    expect(threadNotificationChanged(before, next)).toBe(true);
    expect(threadNotificationAlerts(before, next, 'live')).toBe(false);
    expect(
      threadNotificationAlerts(
        before,
        {
          ...before,
          messageEndSeq: 201,
          previews: [{ ...preview, seq: 201 }],
        },
        'live',
      ),
    ).toBe(true);
    const recoveredTail = {
      ...before,
      messageEndSeq: 201,
      previews: [{ ...preview, seq: 201 }],
    };
    const recovering = { ...before, unreadCount: -1 };
    expect(threadNotificationChanged(recovering, recoveredTail)).toBe(true);
    expect(threadNotificationAlerts(recovering, recoveredTail, 'live')).toBe(
      false,
    );
    expect(
      threadNotificationAlerts(undefined, recoveredTail, 'reconstruction'),
    ).toBe(false);
    expect(
      threadNotificationAlerts(null, recoveredTail, 'reconstruction'),
    ).toBe(false);
    expect(threadNotificationAlerts(undefined, recoveredTail, 'live')).toBe(
      true,
    );
    expect(
      threadNotificationAlerts(
        before,
        { ...recoveredTail, unreadCount: -1 },
        'live',
      ),
    ).toBe(false);
  });
});
