import type { HistoryAnchor } from '../../../../../shared/quote-chain';

/** Chatbox positioning intent, separate from source page sizes and query cursors. */
export type ChatboxWindowTarget =
  | { readonly kind: 'latest' }
  | { readonly kind: 'read'; readonly seq: number | null }
  | { readonly kind: 'message'; readonly anchor: HistoryAnchor };
