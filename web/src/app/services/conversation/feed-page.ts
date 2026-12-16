import type { ConversationItem } from '../model';

/** Local committed projection scan. The upper bound is fixed for one round. */
export interface ConversationFeedRequest {
  after: number;
  through: number;
  take: number;
}

export interface ConversationFeedPage {
  items: ConversationItem[];
  scannedThrough: number;
  hasMore: boolean;
}
