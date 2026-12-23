import { TestBed } from '@angular/core/testing';
import { firstValueFrom, NEVER } from 'rxjs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { MessageRepository } from '../../services/message-repository.service';
import type { Message } from '../../services/model';
import {
  ThreadSendOutbox,
  type SendingTask,
} from '../../services/thread-send-outbox.service';
import { HttpItemSource } from './http-item-source';

type Query = HttpItemSource['queryHistory'];
type History = Awaited<ReturnType<Query>>;
const gap = {
  kind: 'serverGap',
  left: 4,
  right: 8,
  state: 'SERVER_PENDING',
} as const;
const bounded = { direction: 'newer', left: 2, right: 12, count: 3 } as const;
const activity = {
  renderId: 'tail',
  requestId: 'scan',
  start: 12,
  end: 2,
  facts: [],
};

function row(seq: number): Message {
  return {
    seq,
    threadId: 42,
    originSeq: null,
    namespaceId: 0,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 1,
    creator: { account: 'alice', namespaceId: 0 },
    createdAt: 1,
    updatedAt: 1,
    isDeleted: false,
    localState: 'READY',
    contentType: 'PURE_TEXT',
    content: '{"text":"hello"}',
    clientMessageId: `id-${seq}`,
  };
}

function setup(result: Partial<History>) {
  const forThread = vi.fn<ThreadSendOutbox['forThread']>().mockReturnValue([]);
  const confirm = vi
    .fn<ThreadSendOutbox['confirm']>()
    .mockResolvedValue(undefined);
  const readQuoteTarget = vi.fn<MessageRepository['readQuoteTarget']>();
  const commitMessagePage = vi.fn<MessageRepository['commitMessagePage']>();
  TestBed.configureTestingModule({
    providers: [
      { provide: MessageRepository, useValue: { commitMessagePage, readQuoteTarget } },
      { provide: ThreadSendOutbox, useValue: { forThread, confirm } },
    ],
  });
  const { signal } = new AbortController();
  const source = new HttpItemSource(
    42,
    TestBed.inject(MessageRepository),
    TestBed.inject(ThreadSendOutbox),
    signal,
    NEVER,
    { queryQuoteChain: vi.fn(), queryBySeqs: vi.fn(), queryMessageHistoryPage: vi.fn() },
  );
  onTestFinished(() => source.destroy());
  // Isolate placement and reconciliation from storage and HTTP.
  const query = vi.fn<Query>().mockResolvedValue({
    items: [],
    pendingPages: [],
    hasOld: false,
    hasNew: true,
    ...result,
  });
  source['queryHistory'] = query;
  return { source, signal, query, forThread, confirm, commitMessagePage, readQuoteTarget };
}

describe('HttpItemSource preview cache', () => {
  it('reads a shared target once per page and reserves loading for a cache miss', async () => {
    const quoted = (seq: number) => ({...row(seq), content: JSON.stringify({text:'reply',quote:{namespaceId:0,originSeq:2}})});
    const {source,signal,readQuoteTarget} = setup({items:[quoted(3),quoted(4),row(5)]});
    readQuoteTarget.mockResolvedValueOnce(undefined).mockResolvedValueOnce({kind:'message', message:row(2)});
    for (const kind of ['loading','ready']) {
      const {older} = await source.loadWindow({kind:'latest',count:3},signal);
      for (const item of older.slice(0,2)) {
        if (!('seq' in item)) throw new Error('Expected message');
        expect(item.quoteTarget).toEqual({kind:'local',seq:2});
        expect(item.previewData?.kind).toBe(kind);
      }
      expect(older[2]).not.toHaveProperty('quoteTarget');
    }
    expect(readQuoteTarget).toHaveBeenCalledTimes(2);
  });
});

describe('HttpItemSource window placement', () => {
  it.each([
    { messageId: 3, split: 0 },
    { messageId: 5, split: 1 },
    { messageId: 8, split: 1 },
    { messageId: 9, split: 2 },
    { messageId: 11, split: 3 },
  ])(
    'starts newer at the first message or gap reaching $messageId',
    async ({ messageId, split }) => {
      const { source, signal, query } = setup({
        items: [row(3), gap, row(10)],
      });
      const request = {
        kind: 'around',
        messageId,
        olderCount: 6,
        newerCount: 2,
      } as const;
      const slots = [
        expect.objectContaining({ seq: 3 }),
        gap,
        expect.objectContaining({ seq: 10 }),
      ];
      expect(await source.loadWindow(request, signal)).toEqual({
        older: slots.slice(0, split),
        newer: slots.slice(split),
        hasOld: false,
        hasNew: true,
      });
      expect(query.mock.calls.map(([q]) => q)).toEqual([request]);
    },
  );

  it('puts start and latest on opposite sides without inferring evidence from the empty half', async () => {
    const { source, signal } = setup({ items: [gap] });
    expect(
      await source.loadWindow({ kind: 'start', count: 3 }, signal),
    ).toEqual({
      older: [],
      newer: [gap],
      hasOld: false,
      hasNew: true,
    });
    expect(
      await source.loadWindow({ kind: 'latest', count: 3 }, signal),
    ).toEqual({
      older: [gap],
      newer: [],
      hasOld: false,
      hasNew: true,
    });
  });
});

describe('HttpItemSource scan evidence', () => {
  it.each([
    { direction: 'older', kind: 'gap-older', before: 13, through: 3 },
    { direction: 'newer', kind: 'gap-newer', after: 2, through: 12 },
  ] as const)(
    'translates (2,12] to a single $direction query and retains deleted-only progress',
    async ({ direction, ...bounds }) => {
      const gapCoverage = { scannedThrough: 7, hasMore: true };
      const { source, query, signal } = setup({
        items: [{ ...row(direction === 'older' ? 10 : 4), isDeleted: true }],
        gapCoverage,
        hasOld: false,
        hasNew: false,
      });
      expect(
        await source.requestGapPage({ ...bounded, direction }, signal),
      ).toEqual({ items: [], ...gapCoverage });
      expect(query.mock.calls.map(([q]) => q)).toEqual([
        { ...bounds, count: 3 },
      ]);
    },
  );

  it.each([
    { left: -1 },
    { left: 0.5 },
    { right: 2 },
    { right: 1 },
    { right: Number.MAX_SAFE_INTEGER },
    { right: NaN },
    { count: 0 },
    { count: 1.5 },
  ])(
    'rejects invalid gap coordinates or count before querying: %j',
    async (patch) => {
      const { source, signal, query } = setup({});
      await expect(
        source.requestGapPage({ ...bounded, ...patch }, signal),
      ).rejects.toThrow('Invalid bounded gap request');
      expect(query).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, 1, 13, 3.5, NaN])(
    'rejects missing or invalid gap coverage %s before persistence',
    async (scannedThrough) => {
      const { source, signal, commitMessagePage } = setup({
        pendingPages: [
          {
            threadId: 42,
            messages: [],
            gaps: [],
            scan: { left: 2, right: 12 },
          },
        ],
        gapCoverage:
          scannedThrough === undefined
            ? undefined
            : { scannedThrough, hasMore: true },
      });
      await expect(source.requestGapPage(bounded, signal)).rejects.toThrow(
        'invalid bounded gap coverage',
      );
      expect(commitMessagePage).not.toHaveBeenCalled();
    },
  );

  it('keeps activity bounded by the captured request and returns coverage independent of visible rows', async () => {
    const activityCoverage = { coveredAfter: 6, hasMore: true };
    const { source, signal, query } = setup({
      activityCoverage,
      hasNew: false,
    });
    const result = await source.requestActivity(activity, signal);
    expect(query.mock.calls.map(([q]) => q)).toEqual([
      { kind: 'activity', start: 12, end: 2, count: 20 },
    ]);
    expect(result).toEqual({
      kind: 'activity-result',
      request: activity,
      items: [],
      ...activityCoverage,
    });
    expect(result.request).toBe(activity);
  });

  it.each([undefined, 1, 13])(
    'rejects absent or out-of-range activity coverage %s before outbox work',
    async (coveredAfter) => {
      const { source, signal, forThread } = setup({
        activityCoverage:
          coveredAfter === undefined
            ? undefined
            : { coveredAfter, hasMore: true },
      });
      await expect(source.requestActivity(activity, signal)).rejects.toThrow(
        'invalid Activity scan coverage',
      );
      expect(forThread).not.toHaveBeenCalled();
    },
  );
});

describe('HttpItemSource send reconciliation', () => {
  function task(seq: number, phase: 'failed' | 'sending'): SendingTask {
    return {
      task: {
        threadId: 42,
        clientMessageId: `id-${seq}`,
        item: { type: 'PURE_TEXT', content: 'hello' },
      },
      execution: { kind: 'message', phase },
    };
  }

  it('retires only visible failed matches on windows, newer pages and activity, never on older or bounded scans', async () => {
    const { source, signal, forThread, confirm } = setup({
      items: [row(3), row(4), gap, { ...row(10), isDeleted: true }],
      gapCoverage: { scannedThrough: 12, hasMore: false },
      activityCoverage: { coveredAfter: 2, hasMore: false },
    });
    forThread.mockReturnValue([
      task(3, 'failed'),
      task(4, 'sending'),
      task(10, 'failed'),
      task(11, 'failed'),
    ]);
    await source.requestGapPage(bounded, signal);
    expect(await firstValueFrom(source.requestOlder(13, 20))).toMatchObject({
      kind: 'items',
    });
    expect(forThread).not.toHaveBeenCalled();
    await source.loadWindow({ kind: 'latest', count: 20 }, signal);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await firstValueFrom(source.requestNewer(2, 20))).toMatchObject({
      kind: 'items',
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    await source.requestActivity(activity, signal);
    expect(forThread.mock.calls).toEqual([[42], [42], [42]]);
    expect(confirm.mock.calls).toEqual([
      [42, ['id-3']],
      [42, ['id-3']],
      [42, ['id-3']],
    ]);
  });
});
