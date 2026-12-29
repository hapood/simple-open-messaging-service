import type { HistoryAnchor } from '../../../../../shared/quote-chain';

export type CenterEdge = 'top' | 'bottom';

/** Chatbox positioning intent, separate from source page sizes and query cursors. */
export type ChatboxWindowTarget =
  | { readonly kind: 'latest' }
  | { readonly kind: 'read'; readonly seq: number }
  | { readonly kind: 'message'; readonly anchor: HistoryAnchor; readonly edge: CenterEdge };
