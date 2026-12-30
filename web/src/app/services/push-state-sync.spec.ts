import { describe, expect, it } from 'vitest';
import { syncPushState } from './push-state-sync';
import type { AccountState } from '../../../../shared/account-state';

const baseState: AccountState = {
  selfProfile: {
    id: 1,
    account: 'me',
    isGroup: false,
    namespaceId: 0,
    profileRev: 1,
    isDeleted: false,
  },
  selfIdentity: { account: 'me' },
  composerDrafts: [],
  threadFeedCursor: null,
  stateFeedId: 1,
  stateFeedFullThrough: null,
  stateFeedTarget: 1,
  profileNamespaceChangeEndId: null,
  intentRequestEndId: '0',
  intentRequestReadId: '0',
  intentRequestOptimisticReadId: null,
};

describe('state feed synchronization', () => {
  it('reports the post-sync cursor and converges the read target', async () => {
    let state: AccountState = { ...baseState };
    const storage = {
      readAccountState: async (): Promise<AccountState> => ({ ...state }),
      advanceStateFeedTarget: async (target: number): Promise<void> => {
        state = {
          ...state,
          stateFeedTarget: Math.max(state.stateFeedTarget, target),
        };
      },
      applyStateFeedPage: async (
        _items: unknown[],
        cursor: number,
      ): Promise<void> => {
        state = { ...state, stateFeedId: cursor };
      },
      withStateFeedLock: async <T>(work: () => Promise<T>): Promise<T> =>
        work(),
    };
    const request = async (query: { through: number }) => ({
      code: 0,
      data: {
        mode: 'delta' as const,
        items: [],
        scannedThrough: query.through,
        stateFeedEndId: query.through,
        hasMore: false,
      },
    });

    const first = await syncPushState(storage, 2, request);
    expect(first).toEqual({ cursor: 2 });
    const second = await syncPushState(storage, 3, request);
    expect(second).toEqual({ cursor: 3 });
    expect(state.stateFeedTarget).toBe(3);
  });

  it('captures synchronization errors while still reporting the stored cursor', async () => {
    let state: AccountState = { ...baseState, stateFeedId: 7, stateFeedTarget: 7 };
    const failure = new Error('state feed unavailable');
    const storage = {
      readAccountState: async (): Promise<AccountState> => ({ ...state }),
      advanceStateFeedTarget: async (): Promise<void> => undefined,
      applyStateFeedPage: async (): Promise<void> => undefined,
      withStateFeedLock: async <T>(work: () => Promise<T>): Promise<T> =>
        work(),
    };
    const request = async (): Promise<never> => {
      throw failure;
    };

    const outcome = await syncPushState(storage, 9, request);
    expect(outcome.cursor).toBe(7);
    expect(outcome.error).toBe(failure);
  });
});
