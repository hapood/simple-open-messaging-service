import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThreadFeedHeadWriter } from './thread-feed-head.writer.js';

const state = {
  unreadRevision: 1,
  currentUnreadRevision: 1,
  account: 'reader',
  selfMentionNamespaceId: null,
  unreadCount: -1,
  previewSeqs: [10],
  previewDeletedSeqs: [],
  lastReadSeq: 0,
  messageEndSeq: 10,
  threadProfileRev: 0,
  profileSourceId: null,
  blocked: false,
  clearedSeq: null,
  messageVisibleThroughSeq: null,
};

afterEach(() => vi.restoreAllMocks());

describe('committed unread projection', () => {
  it.each([-1, 0, 4])(
    'recounts same-head coverage to %s without sentinel arithmetic',
    async (count) => {
      vi.spyOn(ThreadFeedHeadWriter, 'readStateInTx').mockResolvedValue(state);
      vi.spyOn(ThreadFeedHeadWriter, 'previewSeqsInTx').mockResolvedValue([10]);
      vi.spyOn(ThreadFeedHeadWriter, 'recountInTx').mockResolvedValue(count);
      const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
      const change = await ThreadFeedHeadWriter.advanceInTx(tx as never, 1, {
        threadId: 1,
        messageEndSeq: 10,
      });
      expect(change.unreadCountChanged).toBe(count !== -1);
      expect(change.synchronizationCompleted ?? false).toBe(count >= 0);
      expect(tx.execute).toHaveBeenCalledTimes(count === -1 ? 1 : 2);
    },
  );

  it('replayed deletion work reads the already-correct count and does not publish', async () => {
    vi.spyOn(ThreadFeedHeadWriter, 'readStateInTx').mockResolvedValue({
      ...state,
      unreadCount: 2,
      previewDeletedSeqs: [10],
    });
    vi.spyOn(ThreadFeedHeadWriter, 'previewSeqsInTx').mockResolvedValue([10]);
    vi.spyOn(ThreadFeedHeadWriter, 'recountInTx').mockResolvedValue(2);
    const tx = { execute: vi.fn().mockResolvedValue({ rows: [{ seq: 10 }] }) };
    expect(
      await ThreadFeedHeadWriter.advanceInTx(tx as never, 1, {
        threadId: 1,
        messageEndSeq: 10,
      }),
    ).toEqual({ unreadCountChanged: false, previewChanged: false });
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it('retains the maximum fence when visibility makes it unavailable', async () => {
    const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
    expect(
      await ThreadFeedHeadWriter.previewSeqsInTx(
        tx as never,
        1,
        1,
        { ...state, messageVisibleThroughSeq: 5 },
        { messageEndSeq: 10 },
      ),
    ).toEqual([10]);
  });

  it('chooses only the maximum eligible candidate for a same-head reverse fill', async () => {
    const tx = { execute: vi.fn().mockResolvedValue({ rows: [{ seq: 9 }] }) };
    expect(
      await ThreadFeedHeadWriter.previewSeqsInTx(
        tx as never,
        1,
        1,
        { ...state, previewSeqs: [5] },
        { messageEndSeq: 10 },
      ),
    ).toEqual([9]);
  });
});
