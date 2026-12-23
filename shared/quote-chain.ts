/** External origin coordinates are selectors, never timeline cursors or cache keys. */
export type HistoryAnchor =
  | { kind: 'local'; seq: number }
  | {
      kind: 'origin';
      namespaceId: number;
      originSeq: number;
      localSeq?: number;
    };

export interface QuoteChainRequest {
  threadId: number;
  /** First node of the page, counted toward take. */
  target: HistoryAnchor;
  take: number;
}

export type QuoteOutcome =
  | { kind: 'syncing'; target: Extract<HistoryAnchor, { kind: 'origin' }> }
  | { kind: 'missing'; target: HistoryAnchor };

export interface QuoteChainPage<M> {
  items: ({ kind: 'message'; message: M } | QuoteOutcome)[];
  hasMore: boolean;
}
