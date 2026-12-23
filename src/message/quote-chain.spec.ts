import { describe, expect, it, vi } from 'vitest';
import { validateSync } from 'class-validator';
import type {
  HistoryAnchor,
  QuoteChainRequest,
} from '../../shared/quote-chain.js';
import { QuoteChainRequestDto } from '../dto/quote-chain.dto.js';
import { pendingOrigin, readQuoteChain } from './quote-chain.js';

const origin = {
  kind: 'origin',
  namespaceId: 8,
  originSeq: 4,
} satisfies HistoryAnchor;
const request: QuoteChainRequest = {
  threadId: 2,
  target: { kind: 'local', seq: 5 },
  take: 2,
};
const scope = { lower: 1, upper: 20, blocked: false };
function row(seq: number, quote?: object) {
  return {
    seq,
    threadId: 2,
    content: JSON.stringify({ quote }),
    publisherNamespaceId: 0,
    originSeq: null,
    isDeleted: false,
  };
}
const first = row(5, { seq: 4, namespaceId: 8 });
const second = {
  ...row(10, { originSeq: 3 }),
  publisherNamespaceId: 8,
  originSeq: 4,
};
const third = row(3);
const find = async (anchor: HistoryAnchor) =>
  [first, second, third].find((m) =>
    anchor.kind === 'local'
      ? anchor.seq === m.seq
      : anchor.originSeq === m.originSeq &&
        anchor.namespaceId === m.publisherNamespaceId,
  );
const pending = async () => true;

describe('quote chains', () => {
  it('follows edges in either seq direction and excludes the pagination seam', async () => {
    expect(await readQuoteChain(request, scope, find, pending)).toEqual({
      items: [
        { kind: 'message', message: first },
        { kind: 'message', message: second },
      ],
      hasMore: true,
    });
    expect(
      await readQuoteChain(
        { ...request, target: { kind: 'local', seq: 3 } },
        scope,
        find,
        pending,
      ),
    ).toEqual({ items: [{ kind: 'message', message: third }], hasMore: false });
    expect(
      await readQuoteChain(
        { ...request, target: { ...origin, localSeq: 5 }, take: 1 },
        scope,
        find,
        pending,
      ),
    ).toEqual({ items: [{ kind: 'message', message: second }], hasMore: true });
  });
  it('ends without a missing item when a visible anchor has no reference', async () => {
    expect(
      await readQuoteChain(
        { ...request, target: { kind: 'local', seq: 3 }, take: 1 },
        scope,
        find,
        pending,
      ),
    ).toEqual({ items: [{ kind: 'message', message: third }], hasMore: false });
  });
  it('recognizes a cycle through the origin alias of the target at the exact page boundary', async () => {
    const cycle = { ...second, content: JSON.stringify({ quote: { seq: 5 } }) };
    const lookup = vi.fn(async (anchor: HistoryAnchor) =>
      anchor.kind === 'local' ? first : cycle,
    );
    expect(
      await readQuoteChain(
        {
          ...request,
          target: { kind: 'local', seq: 10 },
        },
        scope,
        async (target) =>
          target.kind === 'local' && target.seq === 10 ? cycle : lookup(target),
        pending,
      ),
    ).toEqual({
      items: [
        { kind: 'message', message: cycle },
        { kind: 'message', message: first },
      ],
      hasMore: false,
    });
    expect(lookup).toHaveBeenCalledOnce();
  });
  it.each([{ isDeleted: true }, { seq: 1 }, { seq: 20 }, { threadId: 3 }])(
    'stops before an inaccessible node %j',
    async (override) => {
      const lookup = vi.fn(async (anchor: HistoryAnchor) =>
        anchor.kind === 'local' ? first : { ...second, ...override },
      );
      expect(await readQuoteChain(request, scope, lookup, pending)).toEqual({
        items: [
          { kind: 'message', message: first },
          { kind: 'missing', target: origin },
        ],
        hasMore: false,
      });
      expect(lookup).toHaveBeenCalledTimes(2);
    },
  );
  it('does not expose edges of blocked anchors', async () => {
    const lookup = vi.fn(find);
    expect(
      await readQuoteChain(
        request,
        { ...scope, blocked: true },
        lookup,
        pending,
      ),
    ).toEqual({
      items: [{ kind: 'missing', target: request.target }],
      hasMore: false,
    });
    expect(lookup).not.toHaveBeenCalled();
  });
  it('allows only unconfirmed remote coordinates to sync', async () => {
    const absent = async () => undefined;
    for (const anchor of [request.target, { ...origin, namespaceId: 0 }]) {
      expect(
        await readQuoteChain(
          { ...request, target: anchor },
          scope,
          absent,
          pending,
        ),
      ).toEqual({
        items: [{ kind: 'missing', target: anchor }],
        hasMore: false,
      });
    }
    expect(
      await readQuoteChain(
        { ...request, target: origin },
        scope,
        absent,
        pending,
      ),
    ).toEqual({ items: [{ kind: 'syncing', target: origin }], hasMore: true });
    expect(
      await readQuoteChain(
        { ...request, target: origin },
        scope,
        absent,
        async () => false,
      ),
    ).toEqual({ items: [{ kind: 'missing', target: origin }], hasMore: false });
  });
  it('uses range evidence, offset visibility and only forward progress for unclassified coordinates', () => {
    expect(pendingOrigin(4, scope, undefined)).toBe(true);
    expect(pendingOrigin(4, scope, undefined, 3)).toBe(true);
    expect(pendingOrigin(4, scope, undefined, 4)).toBe(false);
    expect(
      pendingOrigin(4, scope, { state: 'PENDING', messageSeqOffset: 15 }),
    ).toBe(true);
    expect(
      pendingOrigin(4, scope, { state: 'PENDING', messageSeqOffset: 16 }),
    ).toBe(false);
    expect(
      pendingOrigin(4, scope, { state: 'COVERED', messageSeqOffset: 0 }),
    ).toBe(false);
    expect(
      pendingOrigin(4, scope, { state: 'UNAVAILABLE', messageSeqOffset: 0 }),
    ).toBe(false);
  });
});

describe('reference request validation', () => {
  const validate = (body: object) =>
    validateSync(Object.assign(new QuoteChainRequestDto(), request, body));
  it('accepts both selectors', () => {
    expect(validate({})).toEqual([]);
    expect(validate({ target: { ...origin, localSeq: 3 } })).toEqual([]);
  });
  it.each([
    { take: 0 },
    { take: 51 },
    { take: 1.5 },
    { target: undefined },
    { target: null },
    { target: { kind: 'origin', originSeq: 4 } },
    { target: { ...origin, seq: 1 } },
    { target: { kind: 'local', seq: 0 } },
  ])('rejects malformed input %j', (body) => {
    expect(validate(body).length).toBeGreaterThan(0);
  });
});
