import { TestBed } from '@angular/core/testing';
import { NEVER, of, Subject } from 'rxjs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { MessageRepository } from '../../services/message-repository.service';
import type { MessageRange } from '../../services/message-range';
import type {
  MessageQueryPage,
  MsgService,
} from '../../services/message.service';
import type { Message } from '../../services/model';
import { HttpItemSource } from './http-item-source';
type HistoryQuery = Parameters<HttpItemSource['queryHistory']>[0];

function row(seq: number): Message {
  return {
    seq,
    threadId: 42,
    originSeq: null,
    namespaceId: 0,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 1,
    creator: { account: 'a', namespaceId: 0 },
    createdAt: 1,
    updatedAt: 1,
    isDeleted: false,
    localState: 'READY',
    contentType: 'PURE_TEXT',
    content: '{"text":"hi"}',
  };
}
function page(
  scannedThrough: number,
  hasMore: boolean,
  ...items: MessageQueryPage['items']
) {
  return of({
    code: 0,
    message: '',
    data: { items, scannedThrough, hasMore, resolvedAnchorSeq: null },
  });
}
function bounds(resumeAfter: number, resumeBefore: number) {
  return of({ code: 30006, message: '', data: { resumeAfter, resumeBefore } });
}
function setup(ranges: MessageRange[] = [], head = 10) {
  const queryMessageHistoryPage =
    vi.fn<MsgService['queryMessageHistoryPage']>();
  const getMessageEndSeq = vi
    .fn<MessageRepository['getMessageEndSeq']>()
    .mockResolvedValue(head);
  const getMessageRanges = vi.fn().mockResolvedValue(ranges);
  const queryCachedMessages = vi
    .fn<MessageRepository['queryCachedMessages']>()
    .mockResolvedValue([]);
  const commitMessagePage = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MessageRepository,
        useValue: {
          getMessageEndSeq,
          getMessageRanges,
          queryCachedMessages,
          commitMessagePage,
        },
      },
    ],
  });
  const controller = new AbortController();
  const source = new HttpItemSource(
    42,
    TestBed.inject(MessageRepository),
    controller.signal,
    NEVER,
    { queryQuoteChain: vi.fn(), queryBySeqs: vi.fn(), queryMessageHistoryPage },
  );
  onTestFinished(() => source.destroy());
  const run = (query: HistoryQuery) =>
    source['queryHistory'](query, controller.signal);
  return {
    source,
    run,
    controller,
    getMessageEndSeq,
    getMessageRanges,
    queryCachedMessages,
    commitMessagePage,
    http: queryMessageHistoryPage,
  };
}

describe('HttpItemSource repository and transport', () => {
  it('serves a covered entry locally, and retries a failed cache read without treating it as a miss', async () => {
    const s = setup([
      { threadId: 42, left: 0, right: 10, state: 'LOCAL_COVERED' },
    ]);
    s.queryCachedMessages
      .mockRejectedValueOnce(new Error('cache failed'))
      .mockResolvedValue([row(9), row(5), row(1)]);
    const load = () =>
      s.source.loadWindow({ kind: 'latest', count: 2 }, s.controller.signal);
    await expect(load()).rejects.toThrow('cache failed');
    const window = await load();
    expect(window).toMatchObject({
      older: [{ seq: 5 }, { seq: 9 }],
      hasOld: true,
      hasNew: false,
    });
    expect(s.http).not.toHaveBeenCalled();
    expect(s.commitMessagePage).not.toHaveBeenCalled();
  });
  it('preserves the unknown interval up to a target beyond the local head without HTTP', async () => {
    const s = setup([{ threadId: 42, left: 0, right: 10, state: 'LOCAL_COVERED' }], 10);
    s.queryCachedMessages.mockImplementation(async (_id, order) => order === 'desc' ? [row(10)] : []);
    const result = await s.source.loadWindow(
      { kind: 'around', messageId: 20, olderCount: 5, newerCount: 5 }, s.controller.signal,
    );
    expect(result.cacheEnd).toBe(10);
    expect(result.older).toMatchObject([{ seq: 10 }]);
    expect(result.newer).toEqual([{ kind: 'localGap', left: 10, right: 20 }]);
    expect(s.http).not.toHaveBeenCalled();
    expect(s.commitMessagePage).not.toHaveBeenCalled();
  });
  it('skips the empty older side at the first coordinate and commits only the explicit forward scan', async () => {
    const s = setup();
    s.http.mockReturnValueOnce(
      page(6, true, { kind: 'message', message: row(1) }),
    );
    s.commitMessagePage.mockResolvedValue({ messages: [], ranges: [] });
    const result = await s.source.queryWindow(
      { kind: 'around', messageId: 1, olderCount: 3, newerCount: 4 },
      s.controller.signal,
    );
    expect(result).toEqual({
      older: [],
      newer: [],
      hasOld: false,
      hasNew: true,
    });
    expect(s.http.mock.calls).toEqual([
      [{ threadId: 42, after: 0, through: 10, take: 4 }],
    ]);
    expect(s.commitMessagePage.mock.calls[0][0]).toMatchObject({
      scan: { left: 0, right: 6 },
      messages: [row(1)],
    });
  });
  it('uses confirmed empty coverage for bounded and activity reads without reopening it', async () => {
    const s = setup([
      { threadId: 42, left: 2, right: 10, state: 'LOCAL_COVERED' },
    ]);
    expect(
      await s.source.requestGapPage(
        { left: 2, right: 10, direction: 'newer', count: 2 },
        s.controller.signal,
      ),
    ).toEqual({ items: [], hasMore: false, scannedThrough: 10 });
    expect(
      await s.source.requestActivity(
        { renderId: 'a', requestId: 'b', start: 10, end: 2, facts: [] },
        s.controller.signal,
      ),
    ).toMatchObject({ items: [], hasMore: false, coveredAfter: 2 });
    expect(s.http).not.toHaveBeenCalled();
    expect(s.commitMessagePage).not.toHaveBeenCalled();
  });
  it('queries only unknown portions between covered rows and gaps', async () => {
    const s = setup([
      { threadId: 42, left: 2, right: 5, state: 'LOCAL_COVERED' },
      { threadId: 42, left: 5, right: 7, state: 'SERVER_PENDING' },
    ]);
    s.queryCachedMessages.mockResolvedValue([row(4), row(9)]);
    s.http
      .mockReturnValueOnce(page(2, false, { kind: 'message', message: row(1) }))
      .mockReturnValueOnce(page(9, true, { kind: 'message', message: row(9) }));
    const result = await s.run({ kind: 'start', count: 4 });
    expect(result.items).toEqual([
      row(1),
      row(4),
      { kind: 'serverGap', left: 5, right: 7, state: 'SERVER_PENDING' },
      row(9),
    ]);
    expect(result.pendingPages.map((p) => p.scan)).toEqual([
      { left: 0, right: 2 },
      { left: 7, right: 9 },
    ]);
    expect(result.hasNew).toBe(true);
    expect(s.commitMessagePage).not.toHaveBeenCalled();
  });
  it('bootstraps latest and normalizes a descending empty partial scan', async () => {
    const s = setup();
    s.getMessageEndSeq.mockResolvedValue(undefined);
    s.http
      .mockReturnValueOnce(bounds(3, 15))
      .mockReturnValueOnce(page(9, true));
    const result = await s.run({ kind: 'latest', count: 5 });
    expect(s.http.mock.calls).toEqual([
      [{ threadId: 42 }],
      [{ threadId: 42, before: 15, through: 4, take: 5 }],
    ]);
    expect(result).toMatchObject({
      hasOld: true,
      hasNew: false,
      items: [],
      pendingPages: [{ scan: { left: 8, right: 14 }, messageEndSeq: 14 }],
    });
  });
  it('places the around target on the newer side and handles older and newer independently', async () => {
    const s = setup();
    s.http
      .mockReturnValueOnce(page(1, false, { kind: 'message', message: row(3) }))
      .mockReturnValueOnce(page(5, true, { kind: 'message', message: row(4) }));
    const result = await s.run({
      kind: 'around',
      messageId: 4,
      olderCount: 3,
      newerCount: 1,
    });
    expect(result.items).toEqual([row(3), row(4)]);
    expect(result).toMatchObject({ hasOld: false, hasNew: true });
    expect(s.http.mock.calls).toEqual([
      [{ threadId: 42, before: 4, through: 1, take: 3 }],
      [{ threadId: 42, after: 3, through: 10, take: 1 }],
    ]);
  });
  it('skips nonpositive older extents without I/O', async () => {
    const s = setup();
    expect((await s.run({ kind: 'older', before: 1, count: 5 })).hasOld).toBe(
      false,
    );
    expect(s.getMessageRanges).not.toHaveBeenCalled();
    expect(s.http).not.toHaveBeenCalled();
  });
  it('recovers a cleared forward cursor only inside the requested interval', async () => {
    const s = setup();
    s.http
      .mockReturnValueOnce(bounds(4, 20))
      .mockReturnValueOnce(page(10, false));
    const result = await s.run({ kind: 'newer', after: 1, count: 5 });
    expect(s.http).toHaveBeenLastCalledWith({
      threadId: 42,
      after: 4,
      through: 10,
      take: 5,
    });
    expect(result.pendingPages[0].scan).toEqual({ left: 4, right: 10 });
    expect(result.hasNew).toBe(true);
  });
  it('refreshes a mixed gap in one bounded page without hiding covered cache rows', async () => {
    const s = setup([
      { threadId: 42, left: 3, right: 5, state: 'LOCAL_COVERED' },
    ]);
    s.queryCachedMessages.mockResolvedValue([row(4)]);
    s.http.mockReturnValueOnce(
      page(7, true, { kind: 'gap', left: 2, right: 7, recoverable: false }),
    );
    const result = await s.run({
      kind: 'gap-newer',
      after: 2,
      through: 9,
      count: 5,
    });
    expect(result.gapCoverage).toEqual({ scannedThrough: 7, hasMore: true });
    expect(result.items).toEqual([
      { kind: 'serverGap', left: 2, right: 3, state: 'SERVER_UNAVAILABLE' },
      row(4),
      { kind: 'serverGap', left: 5, right: 7, state: 'SERVER_UNAVAILABLE' },
    ]);
    expect(result.pendingPages[0].messages).toEqual([]);
    expect(s.http).toHaveBeenCalledTimes(1);
  });
  it('normalizes descending gap and Activity boundaries without chasing another page', async () => {
    const s = setup();
    s.http.mockReturnValue(page(7, true));
    expect(
      (await s.run({ kind: 'gap-older', before: 12, through: 4, count: 5 }))
        .gapCoverage,
    ).toEqual({ scannedThrough: 6, hasMore: true });
    expect(
      (await s.run({ kind: 'activity', start: 11, end: 3, count: 5 }))
        .activityCoverage,
    ).toEqual({ coveredAfter: 6, hasMore: true });
    expect(s.http).toHaveBeenCalledTimes(2);
    expect(s.http).toHaveBeenLastCalledWith({
      threadId: 42,
      before: 12,
      through: 4,
      take: 5,
    });
    expect(s.getMessageEndSeq).not.toHaveBeenCalled();
  });
  it('rejects nonprogress and items outside the reported scan even on completion', async () => {
    const s = setup();
    s.http
      .mockReturnValueOnce(page(8, true))
      .mockReturnValueOnce(
        page(6, false, { kind: 'message', message: row(3) }),
      );
    const query = { kind: 'older', before: 8, count: 5 } as const;
    await expect(s.run(query)).rejects.toThrow('no progress');
    await expect(s.run(query)).rejects.toThrow('Invalid history message');
  });
  it('unsubscribes pending HTTP on lifetime abort', async () => {
    const s = setup();
    const response = new Subject<never>();
    s.http.mockReturnValue(response);
    const work = s.run({ kind: 'latest', count: 1 });
    await vi.waitFor(() => expect(response.observed).toBe(true));
    s.controller.abort();
    await expect(work).rejects.toBe(s.controller.signal.reason);
    expect(response.observed).toBe(false);
  });
});
