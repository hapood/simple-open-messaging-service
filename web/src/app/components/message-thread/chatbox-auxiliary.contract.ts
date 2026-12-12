import type { MessageInput } from '../message-cards/message-input';

export type SpinnerSlot = 'top-spinner' | 'bottom-spinner';
export type AuxiliarySlot = SpinnerSlot | 'three-dot';

/** Chatbox-owned data, never an Entry or a message input. */
export interface SpinnerData {
  readonly slot: SpinnerSlot;
  readonly requestId: string;
  readonly direction: 'older' | 'newer';
  /** Request-time neighbour end/start; null represents an empty window. */
  readonly cursor: number | null;
}

export interface SpinnerChange {
  readonly kind: 'spinner-result';
  readonly request: SpinnerData;
  readonly items: readonly MessageInput[];
  readonly hasMore: boolean;
}

// TODO: Define 3dot data with request-time descending start boundary and an
// independent next-message payload (empty array means unchanged). Chatbox owns
// seq/author and sending subscriptions; the component only consumes supplied data.
// Use stable auxiliary slots as map keys and requestId to reject stale results.
// Render auxiliary data separately from Entries within the same positioning div.
// Apply auxiliary-only work independently; trim the opposite side before insertion
// during motion. hasMore creates the next same-direction spinner, never a gap.
// Consume only facts covered by the captured 3dot request; retain newer facts.
