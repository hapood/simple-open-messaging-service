import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { PeerStateFeedPullService } from './peer-state-feed-pull.service.js';
import type { PeerStateFeedPage } from './peer-state-feed.service.js';
import { RemoteFeedCursorUnavailableError } from './federation-feed-cursor-error.js';

function page(scannedThrough: string, hasMore = false): PeerStateFeedPage {
  return {
    items: [],
    scannedThrough,
    stateFeedEndId: scannedThrough,
    profileNamespaceFeedEndId: '0',
    hasMore,
  };
}

function harness(pulledThrough: bigint | null = 0n) {
  const order: string[] = [];
  const epoch = { stateFeedPulledThrough: pulledThrough };
  const limit = vi.fn(async () => [
    { pulledThrough: epoch.stateFeedPulledThrough },
  ]);
  const selectChain = () => ({
    from: () => ({ where: () => ({ limit }) }),
  });
  const whereUpdate = vi.fn(async () => undefined);
  const setUpdate = vi.fn(
    (values: { inboundStateFeedPulledThrough: bigint | SQL }) => ({
      where: async () => {
        const value = values.inboundStateFeedPulledThrough;
        epoch.stateFeedPulledThrough =
          typeof value === 'bigint'
            ? value
            : (epoch.stateFeedPulledThrough ??
              (new PgDialect().sqlToQuery(value).params[0] as bigint));
        order.push('cursor');
        return whereUpdate();
      },
    }),
  );
  const tx = {
    execute: vi.fn().mockResolvedValue({ rows: [{ locked: true }] }),
    select: vi.fn(selectChain),
    update: vi.fn(() => ({ set: setUpdate })),
  };
  const database = {
    db: {
      transaction: vi.fn(async (fn: (value: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
      select: vi.fn(selectChain),
    },
  };
  return {
    service: new PeerStateFeedPullService(database as never),
    database,
    epoch,
    order,
    whereUpdate,
  };
}

describe('PeerStateFeedPullService atomic item application', () => {
  it('reads the current first-page snapshot rather than capping it at an earlier advertisement', async () => {
    const { service, epoch } = harness(10n);
    service.advertise(12, 11n);
    let release!: () => void;
    let fetched!: () => void;
    const started = new Promise<void>((resolve) => {
      fetched = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let publisherHead = '11';
    const fetch = vi.fn(async () => {
      fetched();
      await gate;
      return page(publisherHead);
    });
    const drain = service.run(12, new AbortController().signal, {
      fetch,
      apply: vi.fn(),
    });
    await started;
    // A publisher commit after the notification can be visible to the first request.
    publisherHead = '12';
    release();
    await drain;
    expect(fetch).toHaveBeenCalledWith(10n, undefined);
    expect(epoch.stateFeedPulledThrough).toBe(12n);
  });

  it('keeps an old cancelled drain from clearing a restored drain', async () => {
    const { service } = harness();
    const oldSignal = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const oldDrain = service.run(12, oldSignal.signal, {
      fetch: () => gate.then(() => page('1')),
      apply: vi.fn(),
    });
    await vi.waitFor(() => expect(service['running'].size).toBe(1));
    oldSignal.abort();
    release();
    await expect(oldDrain).rejects.toMatchObject({ name: 'AbortError' });
    const restored = new AbortController();
    await service.run(12, restored.signal, {
      fetch: async () => page('1'),
      apply: vi.fn(),
    });
    expect(restored.signal.aborted).toBe(false);
    expect(service['running'].size).toBe(0);
  });

  it('finishes the admitted page before the next-page quota gate pauses, then resumes at its cursor', async () => {
    const { service, epoch } = harness();
    let exhausted = false;
    const applied: string[] = [];
    const item = (id: string) => ({
      account: '!group',
      eventType: 'THREAD_CONTENT_HEAD' as const,
      feedId: id,
      generatedAt: 0,
      body: { messageEndSeq: 0, tombstoneEndSeq: 0 },
    });
    const callbacks = {
      fetch: async (after?: bigint) => {
        if (exhausted) throw new Error('quota paused');
        return after === 0n
          ? {
              ...page('2', true),
              stateFeedEndId: '3',
              items: [item('1'), item('2')],
            }
          : { ...page('3'), items: [item('3')] };
      },
      apply: async (_tx: unknown, p: PeerStateFeedPage) => {
        applied.push(p.items[0].feedId);
      },
      afterCommit: async () => {
        exhausted = true;
      },
    };
    await expect(
      service.run(12, new AbortController().signal, callbacks),
    ).rejects.toThrow('quota paused');
    expect(applied).toEqual(['1', '2']);
    expect(epoch.stateFeedPulledThrough).toBe(2n);
    exhausted = false;
    await service.run(12, new AbortController().signal, callbacks);
    expect(applied).toEqual(['1', '2', '3']);
    expect(epoch.stateFeedPulledThrough).toBe(3n);
  });

  it('publishes each item only after its state and cursor commit', async () => {
    const { service, order } = harness();
    await service.run(12, new AbortController().signal, {
      fetch: async () => ({
        ...page('1'),
        items: [
          {
            account: '!group',
            eventType: 'THREAD_CONTENT_HEAD',
            feedId: '1',
            generatedAt: 0,
            body: {
              messageEndSeq: 0,
              tombstoneEndSeq: 0,
              groupMetaFeedEndId: '1',
            },
          },
        ],
      }),
      apply: async () => void order.push('state'),
      afterCommit: async () => void order.push('publish'),
    });
    expect(order).toEqual(['state', 'cursor', 'publish']);
  });

  it('rolls the page back without publishing when one state item is invalid', async () => {
    const { service, order, whereUpdate } = harness();
    await expect(
      service.run(12, new AbortController().signal, {
        fetch: async () => ({
          ...page('1'),
          items: [
            {
              account: '!group',
              eventType: 'THREAD_CONTENT_HEAD',
              feedId: '1',
              generatedAt: 0,
              body: {},
            },
          ],
        }),
        apply: async () => {
          order.push('state');
          throw new Error('invalid state');
        },
        afterCommit: async () => void order.push('publish'),
      }),
    ).rejects.toThrow('invalid state');
    expect(order).toEqual(['state']);
    expect(whereUpdate).not.toHaveBeenCalled();
  });

  it('commits asynchronous work together with the item cursor', async () => {
    const { service, order, whereUpdate } = harness();
    const afterCommit = vi.fn();

    await service.run(12, new AbortController().signal, {
      fetch: async () => ({
        ...page('1'),
        items: [
          {
            account: '!group',
            eventType: 'THREAD_CONTENT_HEAD',
            feedId: '1',
            generatedAt: 0,
            body: {
              messageEndSeq: 0,
              tombstoneEndSeq: 0,
              groupMetaFeedEndId: '8',
            },
          },
        ],
      }),
      apply: async () => {
        order.push('dependency');
      },
      afterCommit,
    });

    expect(order).toEqual(['dependency', 'cursor']);
    expect(whereUpdate).toHaveBeenCalledOnce();
    expect(afterCommit).toHaveBeenCalledOnce();
  });

  it('keeps an earlier item committed when a later item fails', async () => {
    const { service, order } = harness();
    const apply = vi.fn(async (_tx: unknown, itemPage: PeerStateFeedPage) => {
      const feedId = itemPage.items[0]!.feedId;
      order.push(`state-${feedId}`);
      if (feedId === '2') throw new Error('second item failed');
    });
    await expect(
      service.run(12, new AbortController().signal, {
        fetch: async () => ({
          items: [
            {
              account: '!group-a',
              eventType: 'THREAD_CONTENT_HEAD',
              feedId: '1',
              generatedAt: 0,
              body: {},
            },
            {
              account: '!group-b',
              eventType: 'THREAD_CONTENT_HEAD',
              feedId: '2',
              generatedAt: 0,
              body: {},
            },
          ],
          scannedThrough: '2',
          stateFeedEndId: '2',
          profileNamespaceFeedEndId: '0',
          hasMore: false,
        }),
        apply,
        afterCommit: async (itemPage) =>
          void order.push(`publish-${itemPage.items[0]!.feedId}`),
      }),
    ).rejects.toThrow('second item failed');
    expect(order).toEqual(['state-1', 'cursor', 'publish-1', 'state-2']);
  });

  it('resumes from the last committed item after the pull service is recreated', async () => {
    const { service, database, order } = harness();
    const firstApply = vi.fn(
      async (_tx: unknown, itemPage: PeerStateFeedPage) => {
        const feedId = itemPage.items[0]!.feedId;
        order.push(`state-${feedId}`);
        if (feedId === '2') throw new Error('process stopped on item 2');
      },
    );
    await expect(
      service.run(12, new AbortController().signal, {
        fetch: async () => ({
          items: [
            {
              account: '!group-a',
              eventType: 'THREAD_CONTENT_HEAD',
              feedId: '1',
              generatedAt: 0,
              body: {},
            },
            {
              account: '!group-b',
              eventType: 'THREAD_CONTENT_HEAD',
              feedId: '2',
              generatedAt: 0,
              body: {},
            },
          ],
          scannedThrough: '2',
          stateFeedEndId: '2',
          profileNamespaceFeedEndId: '0',
          hasMore: false,
        }),
        apply: firstApply,
        afterCommit: async (itemPage) =>
          void order.push(`publish-${itemPage.items[0]!.feedId}`),
      }),
    ).rejects.toThrow('process stopped on item 2');

    const resumed = new PeerStateFeedPullService(database as never);
    const resumedFetch = vi.fn(async () => ({
      items: [
        {
          account: '!group-b',
          eventType: 'THREAD_CONTENT_HEAD' as const,
          feedId: '2',
          generatedAt: 0,
          body: {},
        },
        {
          account: '!group-c',
          eventType: 'THREAD_CONTENT_HEAD' as const,
          feedId: '3',
          generatedAt: 0,
          body: {},
        },
      ],
      scannedThrough: '3',
      stateFeedEndId: '3',
      profileNamespaceFeedEndId: '0',
      hasMore: false,
    }));
    await resumed.run(12, new AbortController().signal, {
      fetch: resumedFetch,
      apply: async (_tx, itemPage) =>
        void order.push(`state-${itemPage.items[0]!.feedId}`),
      afterCommit: async (itemPage) =>
        void order.push(`publish-${itemPage.items[0]!.feedId}`),
    });

    expect(resumedFetch).toHaveBeenCalledWith(1n, undefined);
    expect(order).toEqual([
      'state-1',
      'cursor',
      'publish-1',
      'state-2',
      'state-2',
      'cursor',
      'publish-2',
      'state-3',
      'cursor',
      'publish-3',
    ]);
  });

  it('rejects unordered or out-of-bound revs before applying state', async () => {
    const { service } = harness(2n);
    const apply = vi.fn();
    await expect(
      service.run(12, new AbortController().signal, {
        fetch: async () => ({
          items: [
            {
              account: 'a',
              eventType: 'THREAD_CONTENT_HEAD',
              feedId: '2',
              generatedAt: 0,
              body: {},
            },
          ],
          scannedThrough: '3',
          stateFeedEndId: '3',
          profileNamespaceFeedEndId: '0',
          hasMore: false,
        }),
        apply,
      }),
    ).rejects.toThrow('unordered');
    expect(apply).not.toHaveBeenCalled();
  });

  it('initializes from zero without warning and continues the drain', async () => {
    const { service, order, epoch } = harness(null);
    const logger = { warn: vi.fn(), log: vi.fn() };
    Object.assign(service, { logger });
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new RemoteFeedCursorUnavailableError(0n, 4n))
      .mockResolvedValueOnce(page('3'));
    await service.run(12, new AbortController().signal, {
      fetch,
      apply: async () => void order.push('state'),
    });
    expect(epoch.stateFeedPulledThrough).toBe(3n);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.log).toHaveBeenCalledWith(
      'initialized state-feed cursor for namespace 12 at 0',
    );
    expect(fetch).toHaveBeenNthCalledWith(1, undefined, undefined);
    expect(fetch).toHaveBeenNthCalledWith(2, 0n, undefined);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([0n, 2n, 4n])(
    'rejects reset to %s for an initialized cursor without changing progress',
    async (resumeAfter) => {
      const { service, epoch, database } = harness(2n);
      const fetch = vi
        .fn()
        .mockRejectedValue(
          new RemoteFeedCursorUnavailableError(resumeAfter, 5n),
        );
      const apply = vi.fn();
      await expect(
        service.run(12, new AbortController().signal, { fetch, apply }),
      ).rejects.toThrow(
        'initialized state-feed cursor rejected for namespace 12 (committedThrough=2',
      );
      expect(epoch.stateFeedPulledThrough).toBe(2n);
      expect(database.db.transaction).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [-1n, 4n],
    [1n, 4n],
    [0n, 0n],
  ])('rejects invalid bootstrap bounds %s / %s', async (after, before) => {
    const { service, epoch, database } = harness(null);
    const fetch = vi
      .fn()
      .mockRejectedValue(new RemoteFeedCursorUnavailableError(after, before));
    await expect(
      service.run(12, new AbortController().signal, { fetch, apply: vi.fn() }),
    ).rejects.toThrow('invalid state-feed bootstrap cursor');
    expect(epoch.stateFeedPulledThrough).toBeNull();
    expect(database.db.transaction).not.toHaveBeenCalled();
  });
});
