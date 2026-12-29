import { describe, expect, it, vi } from 'vitest';
import { createP2PConversation, type ConversationItem } from './model';
import { mergeThreadItems, ThreadOrderIndex } from './thread-list-order';

function row(
  id: number,
  order: number,
  pinnedAt: number | null = null,
  feed = order,
) {
  return createP2PConversation({
    threadId: id,
    account: `peer-${id}`,
    publisherNamespaceId: 0,
    profileRev: 0,
    threadFeedId: feed,
    threadOrderId: order,
    pinned: pinnedAt !== null,
    pinnedAt,
  });
}

const ids = (items: ConversationItem[]) => items.map((item) => item.threadId);

describe('thread list order and ThreadOrderIndex', () => {
  it('orders pins by last-set time and ordinary rows by threadOrderId descending', () => {
    expect(
      ids(
        mergeThreadItems(
          [],
          [row(1, 100, 10), row(2, 50, 20), row(3, 30), row(4, 40)],
        ),
      ),
    ).toEqual([2, 1, 4, 3]);
  });

  it('adopts already-ordered rows in reset() without calling Array.prototype.sort', () => {
    const index = new ThreadOrderIndex();
    const sorted = [row(2, 50, 20), row(1, 100, 10), row(4, 40), row(3, 30)];
    const sort = vi.spyOn(Array.prototype, 'sort');
    try {
      const result = index.reset(sorted);
      expect(sort).not.toHaveBeenCalled();
      expect(ids(result)).toEqual([2, 1, 4, 3]);
      expect(index.get(1)).toBe(sorted[1]);
      expect(index.indexOf(4)).toBe(2);
    } finally {
      sort.mockRestore();
    }
  });

  it('replaces unchanged ordering keys in O(1) via index map without scanning neighbors', () => {
    const index = new ThreadOrderIndex();
    const tail = row(3, 10);
    Object.defineProperty(tail, 'threadOrderId', {
      get: vi.fn(() => 10),
    });
    const r1 = row(1, 30);
    const r2 = row(2, 20);
    index.reset([r1, r2, tail]);

    const spyTailOrder = Object.getOwnPropertyDescriptor(tail, 'threadOrderId')!
      .get as ReturnType<typeof vi.fn>;
    spyTailOrder.mockClear();

    // Mute/read/preview updates advance threadFeedId without changing threadOrderId or pin state.
    const updated = { ...r2, threadFeedId: 99, unreadCount: 5 };
    const next = index.applyUpdates([updated]);
    expect(ids(next)).toEqual([1, 2, 3]);
    expect(next[1]).toBe(updated);
    expect(index.get(2)).toBe(updated);
    expect(index.indexOf(2)).toBe(1);
    expect(spyTailOrder).not.toHaveBeenCalled();
  });

  it('repositions ordinary rows and pins while keeping indexById consistent', () => {
    const index = new ThreadOrderIndex();
    const initial = [row(1, 1, 10), row(2, 100), row(3, 90), row(4, 80)];
    index.reset(initial);

    // Thread 4 receives a new message (threadOrderId advances to 120) and thread 5 arrives at 95.
    const next = index.applyUpdates([row(4, 120, null, 120), row(5, 95)]);
    expect(ids(next)).toEqual([1, 4, 2, 5, 3]);
    for (const [idx, item] of next.entries()) {
      expect(index.indexOf(item.threadId)).toBe(idx);
      expect(index.get(item.threadId)).toBe(item);
    }

    // Re-pinning and unpinning update both sections cleanly.
    const mixed = index.applyUpdates([
      row(1, 70, null, 130),
      row(3, 90, 25, 131),
    ]);
    expect(ids(mixed)).toEqual([3, 4, 2, 5, 1]);
    for (const [idx, item] of mixed.entries()) {
      expect(index.indexOf(item.threadId)).toBe(idx);
    }
  });

  it('uses the final row when the same ID occurs more than once in a batch', () => {
    const final = row(1, 3, null, 3);
    const result = mergeThreadItems(
      [row(1, 1, 10), row(2, 100)],
      [row(1, 2, 20), final],
    );
    expect(ids(result)).toEqual([2, 1]);
    expect(result[1]).toBe(final);
  });

  it('keeps hidden rows after visible rows and supports visibility transitions', () => {
    const hidden = { ...row(2, 2), visible: false };
    const result = mergeThreadItems(
      [row(1, 1), hidden],
      [row(2, 3, 10), { ...row(1, 4), visible: false }],
    );
    expect(ids(result)).toEqual([2, 1]);
    expect(result[0].visible).toBe(true);
    expect(result[1].visible).toBe(false);
  });

  it('rejects missing visible threadOrderId coordinates', () => {
    expect(() =>
      mergeThreadItems([], [{ ...row(1, 1), threadOrderId: 0 }]),
    ).toThrow('Visible thread 1 has no threadOrderId');
  });
});
