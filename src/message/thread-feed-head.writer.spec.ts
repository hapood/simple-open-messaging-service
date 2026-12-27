import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThreadFeedHeadWriter } from './thread-feed-head.writer.js';

const state = {
  unreadRevision: 1,
  currentUnreadRevision: 1,
  account: 'reader',
  selfMentionNamespaceId: null,
  unreadCount: -1,
  notificationPreviewSeqs: [],
  previewSeqs: [10],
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
      vi.spyOn(ThreadFeedHeadWriter, 'previewSeqsInTx').mockResolvedValue({
        previewSeqs: [10],
        notificationPreviewSeqs: [],
      });
      vi.spyOn(ThreadFeedHeadWriter, 'recountInTx').mockResolvedValue(count);
      const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
      const change = await ThreadFeedHeadWriter.advanceInTx(tx as never, 1, {
        threadId: 1,
        messageEndSeq: 10,
      });
      expect(change.unreadCountChanged).toBe(count !== -1);
      expect(change.synchronizationCompleted ?? false).toBe(count >= 0);
      expect(tx.execute).toHaveBeenCalledTimes(count === -1 ? 0 : 1);
    },
  );

  it('replayed deletion work reads the already-correct count and does not publish', async () => {
    vi.spyOn(ThreadFeedHeadWriter, 'readStateInTx').mockResolvedValue({
      ...state,
      unreadCount: 2,
    });
    vi.spyOn(ThreadFeedHeadWriter, 'previewSeqsInTx').mockResolvedValue({
      previewSeqs: [10],
      notificationPreviewSeqs: [],
    });
    vi.spyOn(ThreadFeedHeadWriter, 'recountInTx').mockResolvedValue(2);
    const tx = { execute: vi.fn().mockResolvedValue({ rows: [{ seq: 10 }] }) };
    expect(
      await ThreadFeedHeadWriter.advanceInTx(tx as never, 1, {
        threadId: 1,
        messageEndSeq: 10,
      }),
    ).toEqual({
      unreadCountChanged: false,
      previewChanged: false,
      notificationPreviewChanged: false,
    });
    expect(tx.execute).not.toHaveBeenCalled();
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
    ).toEqual({ previewSeqs: [10], notificationPreviewSeqs: [] });
  });

  it('chooses only the maximum eligible candidate for a same-head reverse fill', async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue({
        rows: [
          { seq: 9, notification: false },
          { seq: 7, notification: true },
        ],
      }),
    };
    expect(
      await ThreadFeedHeadWriter.previewSeqsInTx(
        tx as never,
        1,
        1,
        { ...state, previewSeqs: [5] },
        { messageEndSeq: 10 },
      ),
    ).toEqual({ previewSeqs: [9], notificationPreviewSeqs: [7] });
  });
});
