import type { HistoryAnchor } from '../../services/history-anchor';

/** Chatbox positioning intent, separate from source page sizes and query cursors. */
export type ChatboxWindowTarget =
  | { readonly kind: 'latest' }
  | { readonly kind: 'message'; readonly anchor: HistoryAnchor };
