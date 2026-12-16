import type { MessageInput } from '../message-cards/message-input';

// ActivityEntry represents pending message activity,
// not typing. ActivityEntryComponent renders transform-owned presentation; its
// presence/visibility must not suppress the header's independent outbox indicator.
// TODO: Define ActivityEntry/ActivityChange with their producers after removing the
// old parameter chain. Keep SendActivityChange distinct: it describes outbox facts,
// not the complete ActivityEntry change payload.
export type SpinnerSlot = 'top-spinner' | 'bottom-spinner';

// TODO: Spinner/ActivityEntry existence is represented by the applied Entry list.
// Do not retain Chatbox hasOlderSpinner/hasNewerSpinner/hasActivityEntry mirrors.
// Derive edge decisions during transform from first/last Entries and pass the
// required positioning result directly; do not scan DOM to infer Entry types.
// Keep directional history evidence separate: no spinner does not prove noNewer.
// Request identity, captured boundaries and pending changes are not existence flags.
// Applied Entries are current; the auxiliary map holds next changes. The selected
// next is input to transform, never a second current presentation. Advance current
// with the applied result and clear only captured next records for consumed keys.
// Other directions, unconsumed ActivityEntry changes and reentrant records remain.
// Outer content adds only top/bottom padding around the inner Entry container.
// Every Entry, including spinner and ActivityEntry, has a renderId UUID. Slot identifies
// request direction/placement, not identity. Anchoring accepts any Entry UUID;
// never search for a real message to replace an auxiliary anchor.
// During overscroll, choose the first
// non-padding edge element in the overscroll direction and capture relative geometry.
// After rendering, position that element at the corresponding viewport edge before
// reverse recovery through the same player. DOM supplies geometry, not loading state.
// Empty ordinary content without top loading recovers from the bottom edge. With
// top loading, position directly at the correct top-aligned location instead.

/** Request snapshot carries Entry identity separately from request identity. */
export interface SpinnerData {
  readonly renderId: string;
  readonly slot: SpinnerSlot;
  readonly requestId: string;
  readonly direction: 'older' | 'newer';
  /** Explicit request-time neighbour end/start, including for an empty window. */
  readonly cursor: number;
}

export interface SpinnerChange {
  readonly kind: 'spinner-result';
  readonly request: SpinnerData;
  readonly items: readonly MessageInput[];
  readonly hasMore: boolean;
}

// TODO: Rebuild the ActivityEntry view from transform-owned Entry presentation, not the
// removed independent enabled/visible/continuation/primary-peer input chain.
// Preserve self sending/failed presentation and exact peer seq/author associations.
// Own activity exists for nonzero message/upload/failed counts; preserve normal,
// all-failed and mixed presentation. Durable admission acknowledgement is not send
// completion. Binding teardown must not cancel independently owned outbox execution.
// Do not restore TailAuthorCache's bounded maps, infinity send endpoint, scan-end
// latch or separate projection pass. Pending facts remain lossless until covered by
// the captured request; metadata capacity must never silently discard pending seqs.
// Preserve namespace+account deduplication for displayed avatars, not for facts.
// Carry forward the old presentation intent (earliest pending peer, bounded overlap
// avatars and an ellipsis for overflow) in the transform; finalize its layout there.
// System-author facts may affect coverage without producing a person avatar.
// Transform owns predecessor grouping, primary/overlap avatar selection and overflow;
// the view renders those decisions without a second grouping reducer. Avatar identity
// uses namespace + account; group profile resolution must retain publisher/profile
// namespace context, not assume all group authors belong to the local namespace.
// Preserve demand-driven avatar loading and the sending-panel action. Any visual
// avatar transition must respect integer row heights and component-owned cleanup.
// The removed row owned no requests, tomb subscriptions or durable send execution;
// those remain with their existing owners until the new Entry consumers are wired.
// Define concrete required inputs with the Entry producer, not optional compatibility
// fields or fallback namespace projections. No production ActivityEntry view is wired yet.
// TODO: Define ActivityEntry data with request-time descending start boundary and an
// independent next-message payload (empty array means unchanged). Chatbox owns
// seq/author and sending subscriptions; the component only consumes supplied data.
// Store changes separately by admission key, match Entry UUID and validate requestId.
// Overall transform consumes admitted keys, including ActivityEntry seq/author and avatars.
// Clear unmatched captured records for processed keys after the round; retain
// deferred keys and records added/replaced during the round. All Entries can anchor.
// Tail spinner and ActivityEntry are exclusive (or both absent); switching is replacement
// with a new UUID. Data-only updates retain UUID. Top spinner is independent.
// Top/bottom spinner and ActivityEntry changes share one admission-keyed map. The
// arrival of a spinner change only stores it: no immediate or delayed ordinary check.
// The scroll-edge check alone triggers consumption of its matching spinner change,
// excluding ActivityEntry and independent of padding/trim timers.
// Precompute the opposite trim boundary without mutation; apply trim, repair that
// edge spinner and apply the change in one transform/render. Any height change marks
// a later two-sided inspection through markTrimNeeded's own 100ms check; ordinary
// trim waits for scroll stability and completed rendering. hasMore creates the next
// same-direction spinner, never a gap. Repair the new first/last Entry after trim.
// Consume only facts covered by the captured ActivityEntry request; retain newer facts.
