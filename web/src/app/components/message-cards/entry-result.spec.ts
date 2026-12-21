import { describe, expect, it, vi } from 'vitest';
import { EntryResult } from './entry-result';
import type { ActivityResult } from '../message-thread/activity-entry';
import type { Message } from '../../services/model';

const message = (seq: number): Message => ({
  seq, threadId: 1, namespaceId: 0, originSeq: null, publisherNamespaceId: 0,
  profileNamespaceId: 0, profileRev: 1, creator: { namespaceId: 0, account: 'peer' },
  contentType: 'PURE_TEXT', content: 'text', createdAt: 1, updatedAt: 1,
  isDeleted: false, localState: 'READY',
});
const result = (): ActivityResult => ({
  kind: 'activity-result', request: { renderId: 'a', requestId: 'r', start: 3, end: 0, facts: [] },
  items: [message(1), message(2), message(3)], coveredAfter: 0, hasMore: false,
});
describe('component-local result and tomb merge', () => {
  it('retains pre-fetch/during-fetch tombs and republishes ready results without losing coverage', () => {
    const publish = vi.fn();
    const delivery = new EntryResult<ActivityResult>(publish);
    delivery.tombs(new Map([[1, 'USER_RETRACTION']]));
    delivery.tombs(new Map([[2, 'USER_RETRACTION']]));
    const fetched = result();
    delivery.receive(fetched);
    expect(publish.mock.lastCall?.[0].items.map((item: Message) => item.seq)).toEqual([3]);
    delivery.tombs(new Map([[3, 'USER_RETRACTION']]));
    expect(publish.mock.lastCall?.[0]).toEqual({ ...fetched, items: [] });
    delivery.receive(fetched);
    expect(publish.mock.lastCall?.[0].items).toEqual([]);
    delivery.destroy();
    const calls = publish.mock.calls.length;
    delivery.receive(fetched);
    delivery.tombs(new Map([[4, 'USER_RETRACTION']]));
    expect(publish).toHaveBeenCalledTimes(calls);
  });
});
