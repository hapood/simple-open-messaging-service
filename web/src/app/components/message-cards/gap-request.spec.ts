import { describe, expect, it, vi } from 'vitest';
import type { GapPageResult, GapSource } from '../../lib/chat-box/cb-source';
import type { Message } from '../../services/model';
import { parseSourceMessage } from '../message-thread/source-message';
import { requestGap } from './gap-request';
import { EntryResult } from './entry-result';
import type { EntryChange } from '../../lib/chat-box/chatbox-entry.contract';
import { ChatboxPendingChanges } from '../message-thread/chatbox-pending-changes';

const gap = { kind: 'serverGap', left: 0, right: 100, state: 'SERVER_PENDING' } as const;
const wireMessage = (seq: number): Message => ({
  seq, threadId: 1, namespaceId: 0, originSeq: null, publisherNamespaceId: 0,
  profileNamespaceId: 0, profileRev: 1, creator: { namespaceId: 0, account: 'peer' },
  contentType: 'PURE_TEXT', content: '{"text":"text"}', createdAt: 1, updatedAt: 1,
  isDeleted: false, localState: 'READY',
});
const message = (seq: number) => parseSourceMessage(wireMessage(seq));
function deferred<T>() {
  let complete: (value: T) => void = () => { throw new Error('Not initialized'); };
  const promise = new Promise<T>((resolve) => { complete = resolve; });
  return { promise, complete };
}
function source() {
  const requestGapPage = vi.fn<GapSource['requestGapPage']>();
  return { requestGapPage };
}

describe('mounted Gap bounded sequential demand', () => {
  it('waits for forward coverage before requesting the nonoverlapping reverse remainder', async () => {
    const api = source();
    const first = deferred<GapPageResult>();
    const second = deferred<GapPageResult>();
    api.requestGapPage.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const signal = new AbortController().signal;
    const loading = requestGap(api, gap, signal);
    expect(api.requestGapPage).toHaveBeenCalledExactlyOnceWith(
      { left: 0, right: 100, direction: 'newer', count: 20 }, signal,
    );
    first.complete({ items: [message(2)], scannedThrough: 40, hasMore: true });
    await Promise.resolve();
    expect(api.requestGapPage).toHaveBeenNthCalledWith(2,
      { left: 40, right: 100, direction: 'older', count: 20 }, signal,
    );
    second.complete({ items: [message(99)], scannedThrough: 70, hasMore: true });
    expect(await loading).toEqual([
      message(2), { ...gap, left: 40, right: 70 }, message(99),
    ]);
    expect(api.requestGapPage).toHaveBeenCalledTimes(2);
  });

  it('preserves the local origin of unscanned coordinates between pages', async () => {
    const api = source();
    api.requestGapPage
      .mockResolvedValueOnce({ items: [], scannedThrough: 20, hasMore: true })
      .mockResolvedValueOnce({ items: [], scannedThrough: 80, hasMore: true });
    const local = { kind: 'localGap', left: 0, right: 100 } as const;
    expect(await requestGap(api, local, new AbortController().signal)).toEqual([
      { kind: 'localGap', left: 20, right: 80 },
    ]);
  });

  it('skips reverse loading when a terminal empty forward page covers the interval', async () => {
    const api = source();
    api.requestGapPage.mockResolvedValue({ items: [], scannedThrough: 0, hasMore: false });
    expect(await requestGap(api, gap, new AbortController().signal)).toEqual([]);
    expect(api.requestGapPage).toHaveBeenCalledTimes(1);
  });

  it('uses full terminal reverse coverage and preserves explicit server gap states', async () => {
    const api = source();
    const unavailable = { ...gap, left: 10, right: 20, state: 'SERVER_UNAVAILABLE' } as const;
    api.requestGapPage.mockResolvedValueOnce({ items: [unavailable], scannedThrough: 40, hasMore: true });
    api.requestGapPage.mockResolvedValueOnce({ items: [message(80)], scannedThrough: 70, hasMore: false });
    expect(await requestGap(api, gap, new AbortController().signal)).toEqual([unavailable, message(80)]);
  });

  it('does not infer coverage from empty partial pages or loop when no progress is reported', async () => {
    const api = source();
    api.requestGapPage.mockResolvedValueOnce({ items: [], scannedThrough: 0, hasMore: true });
    api.requestGapPage.mockResolvedValueOnce({ items: [], scannedThrough: 100, hasMore: true });
    expect(await requestGap(api, gap, new AbortController().signal)).toEqual([gap]);
    expect(api.requestGapPage).toHaveBeenCalledTimes(2);
  });

  it('rejects rows outside scanned coverage rather than manufacturing a merge', async () => {
    const api = source();
    api.requestGapPage.mockResolvedValueOnce({ items: [message(80)], scannedThrough: 40, hasMore: true });
    await expect(requestGap(api, gap, new AbortController().signal)).rejects.toThrow('inside reported coverage');
    expect(api.requestGapPage).toHaveBeenCalledTimes(1);
  });

  it('aborting while the forward request is pending prevents reverse demand', async () => {
    const api = source();
    const first = deferred<GapPageResult>();
    api.requestGapPage.mockReturnValue(first.promise);
    const controller = new AbortController();
    const loading = requestGap(api, gap, controller.signal);
    controller.abort();
    first.complete({ items: [], scannedThrough: 20, hasMore: true });
    await expect(loading).rejects.toThrow();
    expect(api.requestGapPage).toHaveBeenCalledTimes(1);
  });

  it('aborting during reverse demand prevents delivery even if the source resolves late', async () => {
    const api = source();
    const second = deferred<GapPageResult>();
    api.requestGapPage.mockResolvedValueOnce({ items: [], scannedThrough: 20, hasMore: true });
    api.requestGapPage.mockReturnValueOnce(second.promise);
    const controller = new AbortController();
    const loading = requestGap(api, gap, controller.signal);
    await Promise.resolve();
    controller.abort();
    second.complete({ items: [message(80)], scannedThrough: 20, hasMore: false });
    await expect(loading).rejects.toThrow();
  });

  it('merges tombs before/during/after demand and on retry without deleting enqueued changes on teardown', async () => {
    const api = source();
    const first = deferred<GapPageResult>();
    api.requestGapPage.mockReturnValueOnce(first.promise);
    api.requestGapPage.mockResolvedValue({ items: [message(1), message(2), message(3)], scannedThrough: 100, hasMore: false });
    const pending = new ChatboxPendingChanges();
    const delivery = new EntryResult<Extract<EntryChange, { kind: 'replace' }>>((change) =>
      pending.enqueue({ kind: 'entry', change }),
    );
    delivery.tombs(new Map([[1, 'USER_RETRACTION']]));
    const loading = requestGap(api, gap, new AbortController().signal);
    delivery.tombs(new Map([[2, 'MODERATION_REMOVAL']]));
    first.complete({ items: [message(1), message(2), message(3)], scannedThrough: 100, hasMore: false });
    delivery.receive({ kind: 'replace', renderId: 'gap', items: await loading });
    expect(pending.entries.get('gap')).toEqual({ kind: 'replace', renderId: 'gap', items: [message(3)] });
    delivery.tombs(new Map([[3, 'USER_RETRACTION']]));
    delivery.receive({ kind: 'replace', renderId: 'gap', items: await requestGap(api, gap, new AbortController().signal) });
    const captured = pending.entries.get('gap');
    expect(captured).toEqual({ kind: 'replace', renderId: 'gap', items: [] });
    delivery.destroy();
    expect(pending.entries.get('gap')).toBe(captured);
  });
});
