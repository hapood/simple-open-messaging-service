import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThreadFeedHeadWriter } from './thread-feed-head.writer.js';
const state = {
  unreadCount: 3,
  unreadRevision: 4,
  currentUnreadRevision: 4,
  lastReadSeq: 2,
  messageEndSeq: 5,
  clearedSeq: null,
  messageVisibleThroughSeq: null,
  blocked: false,
  notificationPreviewSeqs: [],
  previewSeqs: [5],
  threadProfileRev: 0,
  profileSourceId: null,
};
afterEach(() => vi.restoreAllMocks());
describe('revision-fenced interval accounting', () => {
  it('counts only the newly published interval when membership is unchanged', async () => {
    const count = vi
      .spyOn(ThreadFeedHeadWriter, 'recountInTx')
      .mockResolvedValue(2);
    expect(
      await ThreadFeedHeadWriter.countInTx({} as never, 1, 2, state, 2, 7),
    ).toBe(5);
    expect(count).toHaveBeenCalledWith({}, 1, 2, 5, 7);
  });
  it('subtracts only the newly read portion and adds backward reads', async () => {
    const count = vi
      .spyOn(ThreadFeedHeadWriter, 'recountInTx')
      .mockResolvedValue(2);
    expect(
      await ThreadFeedHeadWriter.countInTx({} as never, 1, 2, state, 4, 5),
    ).toBe(1);
    expect(count).toHaveBeenLastCalledWith({}, 1, 2, 2, 4);
    expect(
      await ThreadFeedHeadWriter.countInTx({} as never, 1, 2, state, 0, 5),
    ).toBe(5);
    expect(count).toHaveBeenLastCalledWith({}, 1, 2, 0, 2);
  });
  it.each([{ unreadCount: -1 }, { currentUnreadRevision: 5 }])(
    'recounts the entire interval for %j',
    async (patch) => {
      const count = vi
        .spyOn(ThreadFeedHeadWriter, 'recountInTx')
        .mockResolvedValue(1);
      expect(
        await ThreadFeedHeadWriter.countInTx(
          {} as never,
          1,
          2,
          { ...state, ...patch },
          4,
          5,
        ),
      ).toBe(1);
      expect(count).toHaveBeenCalledWith({}, 1, 2, 4, 5);
    },
  );
  it('never adds or subtracts a syncing sentinel', async () => {
    vi.spyOn(ThreadFeedHeadWriter, 'recountInTx').mockResolvedValue(-1);
    expect(
      await ThreadFeedHeadWriter.countInTx({} as never, 1, 2, state, 0, 5),
    ).toBe(-1);
  });
  it('clips arithmetic to clear and visible bounds', async () => {
    const count = vi
      .spyOn(ThreadFeedHeadWriter, 'recountInTx')
      .mockResolvedValue(1);
    expect(
      await ThreadFeedHeadWriter.countInTx(
        {} as never,
        1,
        2,
        {
          ...state,
          clearedSeq: 3,
          messageVisibleThroughSeq: 4,
          unreadCount: 1,
        },
        10,
        5,
      ),
    ).toBe(0);
    expect(count).toHaveBeenCalledWith({}, 1, 2, 3, 4);
  });
});
