import { describe, expect, it, vi } from 'vitest';
import { QuoteOriginEventsService } from '../message/quote-origin-events.service.js';
import { BusinessCode } from '../common/business-code.js';
import type { FederationReverseThreadSource } from './federation-reverse-thread-source.js';
import { S2sResponseError } from './federation-errors.js';
import { FederationThreadReverseRoundExecutorService } from './federation-thread-reverse-round-executor.service.js';
import { FederationThreadReverseRoundService } from './federation-thread-reverse-round.service.js';
import { FederationThreadSyncStateService } from './federation-thread-sync-state.service.js';

function harness(kind: 'GROUP' | 'P2P' = 'GROUP') {
  const states = {
    prepareMessageRound: vi.fn().mockResolvedValue(undefined),
    resolveReverseWindow: vi.fn().mockResolvedValue({
      authorizationEpoch: 7,
      gapId: 12n,
      beforeSeq: 100,
      throughSeq: 40,
      messageSeqOffset: 8,
    }),
    require: vi.fn(),
  };
  const source: FederationReverseThreadSource =
    kind === 'GROUP'
      ? {
          kind: 'GROUP',
          localGroupAuthority: false,
          namespaceId: 12,
          threadId: 31,
          demand: { account: '!group' },
        }
      : {
          kind: 'P2P',
          namespaceId: 12,
          threadId: 31,
          demand: { account: 'bob', peerAccount: 'alice' },
        };
  const rounds = new FederationThreadReverseRoundService(states as never);
  const references = new QuoteOriginEventsService();
  const notify = vi.spyOn(references, 'publishCommitted');
  const executor = new FederationThreadReverseRoundExecutorService(
    {} as never,
    rounds,
    {} as never,
    { commitMessagePageInTx: vi.fn() } as never,
    { publish: vi.fn() } as never,
    { resolve: vi.fn().mockResolvedValue(source) } as never,
    { publishCommitted: vi.fn() } as never,
    { prepare: vi.fn().mockResolvedValue([]) } as never,
    references,
  );
  const batch = {
    response: { data: { messages: [], scannedThrough: 40, hasMore: false } },
    before: 100,
    through: 40,
    prefetchedForwardClosures: new Map(),
  };
  const fetchMessages = vi.fn().mockResolvedValue({
    result: { kind: 'page', scannedThrough: 40, hasMore: false },
    batch,
  });
  const commit = vi.fn().mockResolvedValue(undefined);
  Object.assign(executor, {
    fetchMessages,
    commit,
    markUnavailable: vi.fn().mockResolvedValue(undefined),
  });
  return { executor, fetchMessages, commit, source, batch, notify };
}

describe('FederationThreadReverseRoundExecutorService', () => {
  it.each([false, true])(
    'commits reverse facts and progress without a preview dependency (rollback=%s)',
    async (rollback) => {
      const { source, batch } = harness();
      const events: string[] = [];
      const tx = {
        select: () => ({ from: () => ({ where: async () => [{
          leftExclusive: 0, rightInclusive: 120, messageSeqOffset: 8, state: 'COVERED',
        }] }) }),
      };
      const threadLock = { tx, threadId: source.threadId };
      const publish = vi.fn(async () => {
        events.push('publish');
      });
      const effects: unknown[] = [];
      const apply = vi.fn(async (actualTx) => {
        expect(actualTx).toBe(tx);
        events.push('facts');
        return effects;
      });
      const finalize = vi.fn(async (actualTx) => {
        expect(actualTx).toBe(tx);
        events.push('finalize');
      });
      const progress = vi
        .spyOn(FederationThreadSyncStateService, 'commitReverseBatchInTx')
        .mockImplementation(async (actualTx, params) => {
          expect(actualTx).toBe(tx);
          await params.writeMessages(threadLock as never, async () => null);
          events.push('progress');
          return 40;
        });
      const failure = new Error('rollback reverse batch');
      const executor = Object.create(
        FederationThreadReverseRoundExecutorService.prototype,
      );
      Object.assign(executor, {
        database: {
          db: {
            transaction: async (run: (tx: unknown) => Promise<void>) => {
              const result = await run(tx);
              if (rollback) throw failure;
              events.push('commit');
              return result;
            },
          },
        },
        preparation: { prepare: vi.fn().mockResolvedValue([]) },
        inboundMessageCommits: {
          commitMessagePageInTx: apply,
        },
        messageEffects: { publish },
        historyIntervals: { publishCommitted: vi.fn() },
      });
      try {
        const result = executor.commit(
          source,
          {
            authorizationEpoch: 7,
            gapId: 12n,
            gapBeforeSeq: 100,
            nextBeforeSeq: 40,
            throughSeq: 40,
            messageSeqOffset: 8,
          },
          true,
          batch,
          new AbortController().signal,
        );
        if (rollback) {
          await expect(result).rejects.toBe(failure);
          expect(publish).not.toHaveBeenCalled();
          expect(
            executor.historyIntervals.publishCommitted,
          ).not.toHaveBeenCalled();
          expect(events).toEqual(['progress']);
          expect(apply).not.toHaveBeenCalled();
          expect(finalize).not.toHaveBeenCalled();
        } else {
          await result;
          expect(
            executor.historyIntervals.publishCommitted,
          ).toHaveBeenCalledWith({ threadId: source.threadId, left: 47, right: 107 });
          expect(events).toEqual(['progress', 'commit']);
          expect(publish).not.toHaveBeenCalled();
        }
      } finally {
        progress.mockRestore();
      }
    },
  );

  it.each([
    [true, 'GROUP', 'account=%21group', 'false'],
    [false, 'GROUP', 'account=%21group', 'true'],
    [false, 'P2P', 'account=bob&peerAccount=alice', 'true'],
  ] as const)(
    'sets the reverse message filter (authority=%s, kind=%s)',
    async (authority, kind, demand, includeSelf) => {
      const { source } = harness(kind);
      if (source.kind === 'GROUP') source.localGroupAuthority = authority;
      const fetch = vi.fn().mockResolvedValue({
        data: { messages: [], scannedThrough: 40, hasMore: false },
      });
      const executor = Object.create(
        FederationThreadReverseRoundExecutorService.prototype,
      );
      Object.assign(executor, { threadResources: { fetch } });
      const signal = new AbortController().signal;
      await executor.fetchMessages(
        source,
        {
          before: 100,
          through: 40,
          take: 20,
        },
        signal,
      );
      expect(fetch).toHaveBeenCalledWith(
        31,
        `/somfp/v1/messages?${demand}&before=100&through=40&take=20&includeSelf=${includeSelf}`,
        source.namespaceId,
        signal,
        16 * 1024 * 1024,
      );
    },
  );
  it.each([
    // The federation wire has no gap items: a completed page must have scanned
    // through the requested boundary, and a partial page must not claim it.
    [{ messages: [], scannedThrough: 60, hasMore: false }],
    [{ messages: [], scannedThrough: 40, hasMore: true }],
    [{ messages: [], scannedThrough: 39, hasMore: false }],
    [{ messages: [], scannedThrough: 100, hasMore: false }],
  ])(
    'rejects a reverse page whose progress contradicts its request: %j',
    async (data) => {
      const { source } = harness();
      const executor = Object.create(
        FederationThreadReverseRoundExecutorService.prototype,
      );
      Object.assign(executor, {
        threadResources: { fetch: vi.fn().mockResolvedValue({ data }) },
      });
      await expect(
        executor.fetchMessages(
          source,
          { before: 100, through: 40, take: 20 },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        bizCode: BusinessCode.FEDERATION_MALFORMED,
        message: 'peer returned an invalid reverse message page boundary',
      });
    },
  );

  it('classifies hidden history by whether the peer refuses the whole window', async () => {
    // The peer floor is 100. The wire has no gap items, so only a refusal can
    // distinguish hidden positions from empty ones inside a returned page.
    const { source } = harness();
    const signal = new AbortController().signal;
    const executor = (fetch: ReturnType<typeof vi.fn>) => {
      const instance = Object.create(
        FederationThreadReverseRoundExecutorService.prototype,
      );
      Object.assign(instance, { threadResources: { fetch } });
      return instance;
    };
    // Nothing was published above the floor yet: the first window is exactly
    // the hidden history and the peer refuses it.
    const refused = executor(
      vi.fn().mockRejectedValue(
        new S2sResponseError(
          'message query cursor is beyond the current thread end',
          200,
          BusinessCode.FEDERATION_FEED_CURSOR_UNAVAILABLE,
          { resumeAfter: 100, resumeBefore: 101 },
        ),
      ),
    );
    await expect(
      refused.fetchMessages(source, { before: 101, through: 1, take: 50 }, signal),
    ).resolves.toMatchObject({ result: { kind: 'history-boundary' }, batch: null });

    // One message above the floor: the first window spans hidden and available
    // positions, and its completed page accounts for both.
    const paged = executor(
      vi.fn().mockResolvedValue({
        data: { messages: [], scannedThrough: 1, hasMore: false },
      }),
    );
    await expect(
      paged.fetchMessages(source, { before: 102, through: 1, take: 50 }, signal),
    ).resolves.toMatchObject({
      result: { kind: 'page', scannedThrough: 1, hasMore: false },
    });
  });

  it('wakes only committed publisher coordinates, never rolled back pages', async () => {
    const { executor, commit, notify } = harness();
    const signal = new AbortController().signal;
    commit.mockRejectedValueOnce(new Error('rollback'));
    await expect(executor.run(31, 12, signal)).rejects.toThrow('rollback');
    expect(notify).not.toHaveBeenCalled();
    await executor.run(31, 12, signal);
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      threadId: 31, namespaceId: 12, first: 40, last: 99,
    });
  });

  it('executes one group gap without changing wire boundaries', async () => {
    const { executor, fetchMessages, commit, source, batch } = harness();

    await expect(
      executor.run(31, 12, new AbortController().signal, 20),
    ).resolves.toMatchObject({
      beforeSeq: 100,
      throughSeq: 40,
      batchOldestSeq: 40,
      closesGap: true,
    });
    expect(fetchMessages).toHaveBeenCalledWith(
      source,
      {
        threadId: 31,
        before: 100,
        through: 40,
        take: 20,
      },
      expect.any(AbortSignal),
    );
    expect(commit).toHaveBeenCalledWith(
      source,
      {
        authorizationEpoch: 7,
        gapId: 12n,
        gapBeforeSeq: 100,
        nextBeforeSeq: 40,
        throughSeq: 40,
        messageSeqOffset: 8,
      },
      true,
      batch,
      expect.any(AbortSignal),
    );
  });

  it('executes P2P history without profile reverse queries', async () => {
    const { executor, commit } = harness('P2P');
    await expect(
      executor.run(31, 12, new AbortController().signal),
    ).resolves.toBeDefined();
    expect(commit).toHaveBeenCalledOnce();
  });

  it('does not commit a fetched reverse page after the caller cancels', async () => {
    const controller = new AbortController();
    const { source, batch } = harness();
    const transaction = vi.fn();
    const prepare = vi.fn().mockImplementation(async () => {
      controller.abort();
      return [];
    });
    const executor = Object.create(
      FederationThreadReverseRoundExecutorService.prototype,
    );
    Object.assign(executor, {
      database: { db: { transaction } },
      preparation: { prepare },
      inboundMessageCommits: { commitMessagePageInTx: vi.fn() },
      messageEffects: { publish: vi.fn() },
      historyIntervals: { publishCommitted: vi.fn() },
    });

    await expect(
      executor.commit(
        source,
        {
          authorizationEpoch: 7,
          gapId: 12n,
          gapBeforeSeq: 100,
          nextBeforeSeq: 40,
          throughSeq: 40,
          messageSeqOffset: 8,
        },
        true,
        batch,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(transaction).not.toHaveBeenCalled();
  });
});
