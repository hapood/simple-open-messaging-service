import type { EntryChange } from '../../lib/chat-box/chat-box-scroller';
import type { SpinnerChange } from './chatbox-auxiliary.contract';
import type { SendActivityChange } from '../../lib/chat-box/send-activity';

import type { ThreadAuthor } from '../../../../../shared/thread-author';

/** Preserve each received fact and its exact sender association, in arrival order.
 * Notifications are not a complete message feed; do not invent skipped seqs. */
export interface LatestMessageNotification {
  readonly seq: number;
  /** Author of this exact seq, not the independently displayed preview. */
  readonly author: ThreadAuthor;
}

/** Host input: submit payload and request admission in one call. */
export type ChatboxChange =
  | { readonly kind: 'entry'; readonly change: EntryChange }
  | { readonly kind: 'spinner'; readonly change: SpinnerChange }
  | { readonly kind: 'activity'; readonly change: SendActivityChange }
  | { readonly kind: 'composer-height'; readonly height: number }
  | { readonly kind: 'top-height'; readonly height: number }
  | { readonly kind: 'unread'; readonly seq: number | null }
  | { readonly kind: 'latest-seq'; readonly notification: LatestMessageNotification };

/** Owned once by the scene's render controller, not duplicated in kernel/provider.
 * This contract is not instantiated by the legacy Chatbox yet. */
export interface ChatboxDisplayState {
  /** Applied position for this display; null means no unread divider. Every
   * transform receives this value as TransformContext.unreadSeq. */
  unreadSeq: number | null;
  /** Latest boundary already known by the applied display, excluding queued facts. */
  knownLatestItemSeq: number | null;
}

/** undefined means no pending update; { seq: null } explicitly removes divider. */
export type PendingUnreadChange = Extract<ChatboxChange, { kind: 'unread' }> | undefined;

export interface ChatboxChangeReceiver {
  requestChange(change: ChatboxChange): void;
  /** Admit eligible pending work without fabricating a new payload. */
  check(): void;
}

/** TODO: Implement in the scene's synchronous render owner.
 * Validate binding identity before accepting asynchronous producer notifications.
 * Keep ordinary Entry changes in a UUID-keyed map. Keep independent auxiliary
 * changes keyed by stable slots (top-spinner, bottom-spinner, three-dot), not UUIDs.
 * Spinner/3dot data belongs to Chatbox, outside message inputs and the Entry list.
 * Render those components through their own data-driven path; one containing div
 * positions the Entries and auxiliary components together. An auxiliary-only change
 * must not require Entry changes, nor must an Entry-only change require auxiliary work.
 * Update strategies select their own group (and spinner direction). Preserve every
 * latest-message notification with its sender in an arrival-ordered array; never
 * collapse this buffer to max(seq). Composer height is one latest-value slot.
 * Unread is another latest-value change: seq sets this display's divider position,
 * null removes it. Distinguish pending null from no pending change. Consumption
 * updates the retained display boundary; transform derives divider placement on
 * every run. No divider-ready flag, cached divider Entry or direct DOM mutation.
 * Live conversation read progress must not silently move this display boundary.
 * Sending state is independent: conversation consumers and Chatbox observe it,
 * never make the sending owner depend on conversation projection. Chatbox submits
 * changes, retains local sending state and calls check(). Activity ahead of the
 * applied knownLatestItemSeq is eligible during scroll animation; queued latest-seq
 * notifications do not advance that comparison boundary.
 * Chatbox alone subscribes to seq/author facts, then supplies sender counts and own
 * sending state to the data-driven 3dot view. No component-owned seq subscription.
 * Model next-message facts as an independent auxiliary payload key; an empty array
 * means no update, not clearing accumulated facts. Final payload types remain TODO.
 * One dirty state and one check entry point; no request scheduler or second
 * copied display list. Select only currently eligible groups for each transaction.
 * After successful application remove only the consumed map records/versions and
 * clear their pending markers. Never clear an entire map after rendering: a
 * reentrant producer may have replaced the same UUID with a newer payload.
 * Consume only the processed prefix of latest-message notifications; retain facts
 * received during the transaction. Clear composer height only if still the consumed
 * version. Remaining deferred/new work keeps dirty, without an immediate retry loop.
 * Ordinary changes wait during motion. Eligible edge/activity changes trim only
 * the opposite side before mutation, protecting visible content and anchor.
 * Composer and top-element heights each have an independent latest-value slot.
 * Both can be consumed during motion and survive initial loading. Tab expansion
 * reports top-height; activation uses the existing geometry check, not a separate
 * scheduler. Measure actual layout height, never a transformed animation rectangle.
 * Apply DOM-anchor compensation without restarting or retargeting the player.
 * Geometry compensation never spends the player's remaining animation distance.
 * Each 3dot request captures its current descending-order start boundary. Consume
 * only the latest facts covered by that request, not everything pending at response
 * time. Newer/uncovered seqs remain and generate the next 3dot. Spinner and 3dot
 * changes use directional trim and remain eligible during scroll animation.
 * Latest-seq facts are consumed at the final 3dot decision; advancing the known
 * boundary does not unsubscribe Chatbox from conversation.
 */
