import type { Message } from '../../services/model';
import type { SpinnerData } from '../../components/message-thread/chatbox-auxiliary.contract';
import type { MessageInput, ServerGap } from '../../components/message-cards/message-input';

export interface EntryView {
  readonly isShowHead: boolean;
  readonly isGroupStart: boolean;
  readonly groupPosition: 'single' | 'head' | 'body' | 'tail';
}

/** Fixed source page size. Requests belong to the host and Entry components. */
export const PAGE_SIZE = 20;

export interface MessageEntry {
  readonly kind: 'message';
  readonly renderId: string;
  readonly message: Message;
  readonly selections: ReadonlyMap<number, boolean>;
  readonly view: EntryView;
}

export interface AlbumEntry {
  readonly kind: 'album';
  readonly renderId: string;
  readonly messages: readonly [Message, ...Message[]];
  readonly selections: ReadonlyMap<number, boolean>;
  readonly view: EntryView;
}

export interface GapEntry {
  readonly kind: 'gap';
  readonly renderId: string;
  readonly data: ServerGap;
}

export interface DateEntry {
  readonly kind: 'date';
  readonly renderId: string;
  /** Raw timestamp used by the date component, not a preformatted label. */
  readonly timestamp: number;
}

export interface UnreadEntry {
  readonly kind: 'unread';
  readonly renderId: string;
}

/** The Entry itself is the immutable request snapshot; no duplicate UUID field. */
export interface SpinnerEntry extends SpinnerData {
  readonly kind: 'spinner';
}

export type ListEntry =
  | MessageEntry
  | AlbumEntry
  | GapEntry
  | DateEntry
  | UnreadEntry
  | SpinnerEntry;

// TODO: Emit dates/unread separators in the same forward neighbour traversal.
// Preserve renderId continuity across message/album replacement and splitting;
// separators participate in trimming and DOM anchors, not auxiliary loading slots.
// Components consume message/messages directly; do not restore items/data/seqs
// aliases or require separators and gaps to carry selection and message view data.

export function isGapItem(message: MessageInput): message is ServerGap {
  return 'kind' in message && message.kind === 'serverGap';
}

/** Complete latest payload, never a component reference, callback or incremental tomb patch. */
export type EntryChange =
  | {
      readonly kind: 'replace';
      readonly renderId: string;
      readonly items: readonly MessageInput[];
      /** Explicit terminal evidence, including an empty terminal delivery. */
      readonly boundary?: 'oldest' | 'newest' | 'both';
    }
  | { readonly kind: 'remove'; readonly renderId: string };

// TODO: Register change dicts with the transform owner alongside their producers.
// Entries remain ordinary component-bound data; no current wrapper or unified next
// parameter object. During the single traversal, consult only admitted dict records.
// Capture record identities/versions so cleanup cannot remove reentrant arrivals.
// Registration does not grant processors separate list passes or render ownership.
// Keep display-level unread/history evidence and initial/new-Entry inputs explicit
// in their owning capabilities, not DOM-derived or duplicated presentation stores.
// Compute trim boundaries and positioning anchors separately for each transaction;
// neither is a persistent splitRenderId or a presumed traversal split.

// The component-owned traversal produces an Entry list (empty means []). Anchor
// resolution and consumed-record tracking stay in the owning render transaction,
// not an empty/positioned result wrapper or an injected pure-function contract.

/**
 * TODO: Implement the single forward Entry/message/Change walk.
 *
 * `older` contains already processed Entries; `pending` is consumed once, with one
 * Entry of lookahead. Use previous/current/next context to update the middle item;
 * either neighbour may be null. Retain the processed predecessor, not a second
 * traversal or a two-item-only updater. Expand only when
 * a Change or neighbour replacement requires it; do not pre-expand the list.
 *
 * Handle gap and media merging, capacity/unread boundaries, presentation flags,
 * date fallback and dividers in this same walk. Include spinner/ActivityEntry Entries:
 * every Entry has a renderId UUID and is eligible as an anchor, not only messages.
 * TODO: Extend ListEntry for ActivityEntry and wire spinner/ActivityEntry transform inputs together
 * with their producers/render consumers; the current union is incomplete. Data updates retain
 * UUID; replacement (including gap/spinner results) creates new Entry UUIDs.
 * Existence of spinner/ActivityEntry comes from Entries, not Chatbox state mirrors.
 * Capture edge positioning decisions while processing first/last Entries; do not
 * reconstruct them from DOM or conflate their presence with history-end evidence.
 * Tail spinner and ActivityEntry are mutually exclusive; both may also be absent. Top spinner
 * is independent. Spinners occur only at window edges, never between messages.
 * ActivityEntry seq/author changes and avatar decisions participate in this same transform.
 * Track whether repositioning is required from change and element types; do not
 * unconditionally reposition or perform a second full-list geometry comparison.
 * Determine UUID continuity and replacement anchors during traversal, not later.
 * Consume only the captured records of admitted change keys. After this traversal,
 * unmatched records for those keys are stale; preserve other keys and newer records.
 * Presentation changes alone do not restart content merging.
 */

/** TODO: When applied noNewer and actual geometric bottom both hold, capture the
 * last Entry's bottom relative to the viewport bottom as the pre-transform anchor.
 * This anchor choice does not depend on focus or follow policy.
 * Resolve its corresponding final UUID anchor in the same transform, including
 * spinner/ActivityEntry; do not search for a real message instead. Outer padding
 * never anchors. Edge recovery decisions come from transform's first/last Entries.
 * If no Entry is mounted, use the empty-render/first-arrival rule.
 * Following requires effective thread focus, not merely activation. Losing focus
 * clears follow synchronously. Gaining focus evaluates applied bottom geometry and
 * latest-end evidence rather than restoring cached pin or forcing a jump. Pending
 * notifications and background changes cannot implicitly re-enable following. */
