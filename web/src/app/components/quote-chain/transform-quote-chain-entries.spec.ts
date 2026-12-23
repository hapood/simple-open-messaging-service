import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { parseSourceMessage } from '../message-thread/source-message';
import { QuoteChainEntries } from './transform-quote-chain-entries';

const message = (seq: number) => ({
  kind: 'message' as const,
  message: parseSourceMessage({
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
    content: JSON.stringify({
      text: 'hello',
      quote: seq === 12 ? { namespaceId: 8, originSeq: 17 } : undefined,
    }),
    clientMessageId: `id-${seq}`,
  }),
});
function setup() {
  const state = new QuoteChainEntries(
    {
      threadId: 42,
      target: { kind: 'local', seq: 4 },
      take: 20,
    },
    signal(new Set<number>()),
    () => false,
  );
  const renderId = state.entries[0].renderId;
  state.reqChange({
    kind: 'page',
    renderId,
    page: { items: [message(12), message(4)], hasMore: true },
  });
  return state;
}

describe('reference changes', () => {
  it('retains inactive work, applying only padding during motion and highlight', () => {
    const state = setup();
    const commit = vi.fn();
    const anchor = vi.fn(() => 0);
    state.requestPadding({ side: 'top', deltaPx: 20 });
    state.requestPadding({ side: 'bottom', deltaPx: 8 });
    state.check(false, false, false, anchor, commit);
    expect(commit).not.toHaveBeenCalled();
    state.check(true, true, false, anchor, commit);
    expect(commit).toHaveBeenCalledWith(
      undefined,
      0,
      { top: 20, bottom: 8 },
      { top: 0, bottom: 0 },
    );
    state.check(true, false, true, anchor, commit);
    expect(anchor).not.toHaveBeenCalled();
    state.check(true, false, false, anchor, commit);
    expect(
      state.entries.map((e) => (e.kind === 'message' ? e.message.seq : e.kind)),
    ).toEqual(['quote-chain-spinner', 12, 4]);
    expect(state.entries[0]).toMatchObject({
      request: {
        threadId: 42,
        target: { kind: 'origin', namespaceId: 8, originSeq: 17 },
        take: 20,
      },
    });
    expect(state.hasPending).toBe(false);
  });
  it('replaces the spinner with a single origin gap, preserving the source split and row identity', () => {
    const state = setup();
    state.check(true, false, false, () => 0, vi.fn());
    const [spinner, first] = state.entries;
    const target = { kind: 'origin' as const, namespaceId: 3, originSeq: 7 };
    state.reqChange({
      kind: 'top-spinner',
      renderId: spinner.renderId,
      page: {
        items: [{ kind: 'syncing', target }, message(13)],
        hasMore: true,
      },
    });
    const commit = vi.fn();
    state.check(true, false, false, () => 1, commit);
    expect(commit).not.toHaveBeenCalled();
    state.check(true, true, true, () => 1, commit, 'top-spinner');
    expect(commit).not.toHaveBeenCalled();
    state.check(true, true, false, () => 1, commit, 'top-spinner');
    expect(commit.mock.calls[0][1]).toBe(2);
    expect(state.entries[0]).toMatchObject({
      kind: 'quote-chain-gap',
      request: { target },
    });
    expect(state.entries[2]).toBe(first);
    expect(state.entries.some((e) => e.kind === 'quote-chain-spinner')).toBe(
      false,
    );
    const gap = state.entries[0];
    state.reqChange({
      kind: 'page',
      renderId: gap.renderId,
      page: { items: [{ kind: 'syncing', target }], hasMore: true },
    });
    state.check(true, false, false, () => 1, commit);
    expect(state.entries[0]).toBe(gap);
    expect(state.entries[2]).toBe(first);
  });
  it('isolates ordinary changes and retains a reentrant top result across a failed render', () => {
    const state = setup();
    const capture = () => 1;
    state.check(true, false, false, capture, vi.fn());
    const [spinner, first] = state.entries;
    state.reqChange({ kind: 'remove', renderId: first.renderId });
    state.reqChange({
      kind: 'top-spinner',
      renderId: spinner.renderId,
      page: { items: [message(13)], hasMore: false },
    });
    state.requestPadding({ side: 'bottom', deltaPx: 18 });
    expect(() =>
      state.check(
        true,
        true,
        false,
        capture,
        () => {
          state.reqChange({
            kind: 'top-spinner',
            renderId: spinner.renderId,
            page: { items: [message(15)], hasMore: false },
          });
          throw new Error('paint');
        },
        'top-spinner',
      ),
    ).toThrow('paint');
    const commit = vi.fn();
    state.check(true, true, false, capture, commit, 'top-spinner');
    expect(commit.mock.calls[0][2]).toEqual({ top: 0, bottom: 18 });
    expect(state.entries[0]).toMatchObject({ message: { seq: 15 } });
    expect(state.entries[1]).toBe(first);
    state.check(true, false, false, capture, commit);
    expect(state.entries).not.toContain(first);
    expect(state.hasPending).toBe(false);
  });
  it('retains failed changes and does not clear reentrant replacements', () => {
    const state = setup();
    expect(() =>
      state.check(
        true,
        false,
        false,
        () => 0,
        () => {
          throw new Error('paint');
        },
      ),
    ).toThrow('paint');
    expect(state.hasPending).toBe(true);
    state.check(
      true,
      false,
      false,
      () => 0,
      (next) =>
        state.reqChange({ kind: 'remove', renderId: next![1].renderId }),
    );
    expect(state.hasPending).toBe(true);
    state.check(true, false, false, () => 1, vi.fn());
    expect(state.entries).toHaveLength(2);
  });
});
