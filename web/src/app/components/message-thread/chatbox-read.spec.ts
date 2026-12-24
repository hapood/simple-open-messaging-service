import { afterEach, describe, expect, it, vi } from 'vitest';
import { visibleReadSeq } from './chatbox-geometry';
import type { ListEntry } from '../../lib/chat-box/chatbox-entry.contract';
import { mergeThreadItems } from '../../services/thread-list-order';
import type { ConversationItem } from '../../services/model';

const entries = [
  { renderId: 'a', kind: 'message', message: { seq: 3 } },
  { renderId: 'b', kind: 'gap' },
  { renderId: 'c', kind: 'album', messages: [{ seq: 7 }, { seq: 8 }] },
  { renderId: 'd', kind: 'activity' },
] as unknown as ListEntry[];
function mounted(hitIndex: number): HTMLElement {
  const container = document.createElement('div');
  entries.forEach(({ renderId }, index) => {
    const row = document.createElement('div');
    row.className = 'msg-entry';
    row.dataset['renderId'] = renderId;
    row.dataset['entryIndex'] = String(index);
    row.append(document.createElement('span'));
    row.getBoundingClientRect = () => new DOMRect(0, index * 40, 100, 40);
    if (index === 0 || index === 2) {
      const group = document.createElement('div');
      group.append(row);
      container.append(group);
    } else container.append(row);
  });
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(container.children[hitIndex]?.firstElementChild ?? null);
  return container;
}

afterEach(() => vi.restoreAllMocks());

describe('visible read position', () => {
  it('includes partial messages and the last member of a visible album', () => {
    expect(visibleReadSeq(entries, mounted(0), 50, 0, 40)).toBe(3);
    expect(visibleReadSeq(entries, mounted(1), 50, 39, 80)).toBe(3);
    expect(visibleReadSeq(entries, mounted(2), 50, 39, 81)).toBe(8);
    expect(visibleReadSeq(entries, mounted(3), 50, 80, 160)).toBe(8);
  });

  it('never reports structural rows, empty viewports or stale mounts', () => {
    expect(visibleReadSeq(entries, mounted(-1), 50, 0, 80)).toBeUndefined();
    expect(visibleReadSeq(entries, mounted(1), 50, 40, 80)).toBeUndefined();
    expect(visibleReadSeq(entries, mounted(3), 50, 120, 160)).toBeUndefined();
    expect(visibleReadSeq(entries, mounted(2), 50, 85, 85)).toBeUndefined();
    expect(visibleReadSeq([...entries].reverse(), mounted(3), 50, 0, 160)).toBeUndefined();
  });

  it('replaces the badge from a committed read-only feed change without moving the row', () => {
    const item = { threadId: 7, visible: true, threadOrderId: 10, threadFeedId: 10,
      pinned: false, lastReadSeq: 3, unreadCount: 2 } as ConversationItem;
    const peer = { ...item, threadId: 6, threadOrderId: 11, threadFeedId: 11 };
    const committed = { ...item, threadFeedId: 12, lastReadSeq: 8, unreadCount: 0 };
    expect(mergeThreadItems([peer, item], [committed])).toEqual([peer, committed]);
    expect(item.unreadCount).toBe(2);
  });
});
