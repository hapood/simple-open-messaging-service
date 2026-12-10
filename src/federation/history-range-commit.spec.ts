import { describe, expect, it, vi } from 'vitest';
vi.mock('../message/thread-fanout-task.js', () => ({
  enqueueCurrentThreadFanoutsInTx: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../common/locks/thread-content-lock.js', () => ({
  requireThreadContentLockInTx: vi.fn(async (tx, threadId) => ({ tx, threadId })),
}));
import { historyRangeTransaction } from './history-range-transaction.fixture.js';
import { FederationThreadSyncStateService } from './federation-thread-sync-state.service.js';

const row = (leftExclusive: number, rightInclusive: number,
  state: 'COVERED' | 'PENDING' | 'UNAVAILABLE', messageSeqOffset = 10) => ({
  leftExclusive, rightInclusive, state, messageSeqOffset,
});

async function commit(
  fixture: ReturnType<typeof historyRangeTransaction>,
  scannedThrough: number,
  beforeSeq: number,
  seqs: number[] = [],
) {
  const offsets: Array<number | null> = [];
  await FederationThreadSyncStateService.commitReverseBatchInTx(fixture.tx as never, {
    threadId: 31, namespaceId: 3, authorizationEpoch: 7, gapId: null,
    beforeSeq, scannedThrough, throughSeq: 1, closesGap: false,
    writeMessages: async (_lock, resolve) => {
      for (const seq of seqs) offsets.push(await resolve(seq));
    },
  });
  return offsets;
}

describe('reverse commit with explicit coverage', () => {
  it('applies unavailable evidence to an empty store without a separate result path', async () => {
    const fixture = historyRangeTransaction([], 0);
    await FederationThreadSyncStateService.markReverseGapUnavailableInTx(fixture.tx as never, {
      threadId: 31, namespaceId: 3, authorizationEpoch: 7, gapId: null,
      throughSeq: 1, beforeSeq: 101,
    });
    expect(fixture.ranges()).toEqual([row(0, 100, 'UNAVAILABLE', 0)]);
  });

  it('preserves covered history while classifying pending and new tail coordinates', async () => {
    const fixture = historyRangeTransaction([
      row(0, 20, 'COVERED', 0), row(20, 40, 'PENDING', 0), row(40, 60, 'COVERED', 0),
    ], 60);
    await FederationThreadSyncStateService.markReverseGapUnavailableInTx(fixture.tx as never, {
      threadId: 31, namespaceId: 3, authorizationEpoch: 7, gapId: null,
      throughSeq: 1, beforeSeq: 101,
    });
    expect(fixture.ranges()).toEqual([
      row(0, 20, 'COVERED', 0), row(20, 40, 'UNAVAILABLE', 0),
      row(40, 60, 'COVERED', 0), row(60, 100, 'UNAVAILABLE', 0),
    ]);
  });
  it('retains covered records instead of deleting completed history', async () => {
    const fixture = historyRangeTransaction([row(0, 99, 'PENDING')]);
    expect(await commit(fixture, 1, 100, [99, 1])).toEqual([10, 10]);
    expect(fixture.ranges()).toEqual([row(0, 99, 'COVERED')]);
    expect(fixture.execute).toHaveBeenCalledTimes(1);
  });

  it.each([{ seqs: [] }, { seqs: [80, 50] }])('commits the same partial scan for slots $seqs', async ({ seqs }) => {
    const fixture = historyRangeTransaction([row(0, 120, 'PENDING')]);
    await commit(fixture, 50, 100, seqs);
    expect(fixture.ranges()).toEqual([
      row(0, 49, 'PENDING'), row(49, 99, 'COVERED'), row(99, 120, 'PENDING'),
    ]);
  });

  it('reserves a new tail before writing and preserves the old mapping', async () => {
    const fixture = historyRangeTransaction([row(0, 100, 'COVERED', 0)], 200);
    expect(await commit(fixture, 130, 151, [150, 140])).toEqual([100, 100]);
    expect(fixture.ranges()).toEqual([
      row(0, 100, 'COVERED', 0), row(100, 129, 'PENDING', 100), row(129, 150, 'COVERED', 100),
    ]);
  });

  it('rejects writes into permanent unavailability', async () => {
    const fixture = historyRangeTransaction([row(0, 120, 'UNAVAILABLE')]);
    await expect(commit(fixture, 90, 121, [110])).rejects.toThrow('unavailable history');
  });

  it('rejects messages outside the confirmed scan', async () => {
    const fixture = historyRangeTransaction([row(0, 120, 'PENDING')]);
    await expect(commit(fixture, 50, 100, [49])).rejects.toThrow('escaped its confirmed scan');
  });
});
