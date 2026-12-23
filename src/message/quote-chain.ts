import type {
  HistoryAnchor,
  QuoteChainPage,
  QuoteChainRequest,
} from '../../shared/quote-chain.js';
import {
  parseMessageContentQuote,
  storedQuoteCoordinate,
} from '../../shared/message-content-quote.js';
import type { message } from '../database/schema.js';

export const MAX_QUOTE_CHAIN_TAKE = 50;
type Origin = Extract<HistoryAnchor, { kind: 'origin' }>;
type Row = Pick<
  typeof message.$inferSelect,
  | 'threadId'
  | 'seq'
  | 'isDeleted'
  | 'publisherNamespaceId'
  | 'originSeq'
  | 'content'
>;

export interface QuoteChainScope {
  lower: number;
  upper: number;
  blocked: boolean;
}

export function pendingOrigin(
  originSeq: number,
  scope: QuoteChainScope,
  range:
    | { state: 'PENDING' | 'COVERED' | 'UNAVAILABLE'; messageSeqOffset: number }
    | undefined,
  forwardProcessedThrough?: number,
): boolean {
  // Only explicit ranges prove a reverse scan. A forward stream instead
  // records the last processed publisher coordinate, not a local sequence.
  if (!range) return originSeq > (forwardProcessedThrough ?? 0);
  const slot = originSeq + range.messageSeqOffset;
  return range.state === 'PENDING' && slot > scope.lower && slot < scope.upper;
}

function key(target: HistoryAnchor): string {
  return target.kind === 'local'
    ? `0:${target.seq}`
    : `${target.namespaceId}:${target.originSeq}`;
}

export async function readQuoteChain<M extends Row>(
  request: QuoteChainRequest,
  scope: QuoteChainScope,
  find: (target: HistoryAnchor) => Promise<M | undefined>,
  pending: (target: Origin) => Promise<boolean>,
): Promise<QuoteChainPage<M>> {
  const { target: anchor, take, threadId } = request;
  if (!Number.isInteger(take) || take < 1 || take > MAX_QUOTE_CHAIN_TAKE)
    throw new RangeError('invalid reference count');
  const items: QuoteChainPage<M>['items'] = [];
  const visited = new Set<string>();
  let target: HistoryAnchor =
    anchor.kind === 'local'
      ? anchor
      : {
          kind: 'origin',
          namespaceId: anchor.namespaceId,
          originSeq: anchor.originSeq,
        };
  while (!visited.has(key(target))) {
    if (items.length === take) return { items, hasMore: true };
    const row = scope.blocked ? undefined : await find(target);
    if (
      !row ||
      row.threadId !== threadId ||
      row.isDeleted ||
      row.seq <= scope.lower ||
      row.seq >= scope.upper
    ) {
      // Tombs and inaccessible rows are terminal even if their publisher is behind.
      if (
        !scope.blocked &&
        !row &&
        target.kind === 'origin' &&
        target.namespaceId !== 0 &&
        (await pending(target))
      ) {
        items.push({ kind: 'syncing', target });
        return { items, hasMore: true };
      }
      items.push({ kind: 'missing', target });
      break;
    }
    // Track both aliases so a cycle at the page limit ends traversal.
    visited.add(`0:${row.seq}`);
    if (row.publisherNamespaceId !== 0 && row.originSeq !== null)
      visited.add(`${row.publisherNamespaceId}:${row.originSeq}`);
    items.push({ kind: 'message', message: row });
    const quote = parseMessageContentQuote(row.content);
    if (!quote) break;
    const { namespaceId, seq } = storedQuoteCoordinate(
      quote,
      row.publisherNamespaceId,
    );
    if (seq <= 0) break;
    target =
      namespaceId === 0
        ? { kind: 'local', seq }
        : { kind: 'origin', namespaceId, originSeq: seq };
  }
  return { items, hasMore: false };
}
