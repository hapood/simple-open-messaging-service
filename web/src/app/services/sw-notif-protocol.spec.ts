import { parseSwNotifMessage, SOMS_NOTIF_MSG } from './sw-notif-protocol';

describe('Push worker message boundaries', () => {
  it('only accepts session-bound focus queries', () => {
    const type = SOMS_NOTIF_MSG.FOCUSED_THREAD;
    expect(parseSwNotifMessage({ type })).toBeNull();
    expect(parseSwNotifMessage({ type, loginSessionId: '' })).toBeNull();
    expect(parseSwNotifMessage({ type, loginSessionId: 'session' })).toEqual({ type, loginSessionId: 'session' });
  });
  it('requires the complete committed coordinate', () => {
    const message = { type: SOMS_NOTIF_MSG.THREAD_COMMITTED, loginSessionId: 'session', feedId: 0, heads: [] };
    expect(parseSwNotifMessage(message)).toEqual(message);
    expect(parseSwNotifMessage({ type: message.type, userId: 1 })).toBeNull();
    expect(parseSwNotifMessage({ ...message, heads: undefined })).toBeNull();
    expect(parseSwNotifMessage({ ...message, type: SOMS_NOTIF_MSG.STATE_COMMITTED })).toBeNull();
    expect(parseSwNotifMessage({ ...message, feedId: -1 })).toBeNull();
  });
  it('preserves ordered committed heads and rejects mismatched coordinates or absent authors', () => {
    const heads = [1, 2].map(threadFeedId => ({ threadFeedId, threadId: 7, seq: threadFeedId + 3,
      author: { account: 'peer', namespaceId: 1 } }));
    const message = { type: SOMS_NOTIF_MSG.THREAD_COMMITTED, loginSessionId: 'session', feedId: 2, heads };
    expect(parseSwNotifMessage(message)).toEqual(message);
    expect(parseSwNotifMessage({ ...message, heads: [heads[0], { ...heads[1], seq: 4 }] })).toBeNull();
    expect(parseSwNotifMessage({ ...message, feedId: 1 })).toBeNull();
    expect(parseSwNotifMessage({ ...message, heads: [{ ...heads[0], author: undefined }] })).toBeNull();
  });
  it('requires a validated target and positive session ID, never a flattened thread ID', () => {
    const message = {
      type: SOMS_NOTIF_MSG.OPEN,
      target: { kind: 'thread', threadId: 7 },
      latestSeq: 8,
      loginSessionId: '00000000-0000-0000-0000-000000000001',
      notificationId: 'card',
    };
    expect(parseSwNotifMessage(message)).toEqual(message);
    for (const latestSeq of [0, 2147483647]) {
      expect(parseSwNotifMessage({ ...message, latestSeq })).toEqual({
        ...message,
        latestSeq,
      });
    }
    for (const latestSeq of [undefined, null, -1, '8', 0.5, 2147483648, NaN]) {
      expect(parseSwNotifMessage({ ...message, latestSeq })).toBeNull();
    }
    for (const invalid of [undefined, 0, '7', 0.5, 2147483648]) {
      expect(
        parseSwNotifMessage({
          ...message,
          target: { kind: 'thread', threadId: invalid },
        }),
      ).toBeNull();
      expect(
        parseSwNotifMessage({ ...message, loginSessionId: invalid }),
      ).toBeNull();
    }
    expect(
      parseSwNotifMessage({
        type: SOMS_NOTIF_MSG.OPEN,
        threadId: 7,
        loginSessionId: '00000000-0000-0000-0000-000000000001',
        notificationId: 'card',
      }),
    ).toBeNull();
    expect(
      parseSwNotifMessage({
        type: SOMS_NOTIF_MSG.OPEN,
        target: { kind: 'friend-requests' },
      }),
    ).toBeNull();
    expect(parseSwNotifMessage({ type: 'unknown' })).toBeNull();
  });
});
