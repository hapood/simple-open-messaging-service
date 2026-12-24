import type {
  EntryChange,
  QuotePreviewChange,
} from '../../lib/chat-box/chatbox-entry.contract';
import type { ActivityResult } from './activity-entry';
import type { SpinnerChange } from './chatbox-auxiliary.contract';
import type { PaddingChange } from './chatbox-padding.contract';
import type { SendActivityChange } from '../../lib/chat-box/send-activity';

import type { ThreadAuthor } from '../../../../../shared/thread-author';

/** Preserve each received fact and its exact sender association, in arrival order.
 * Notifications are not a complete message feed; do not invent skipped seqs. */
export interface LatestMessageNotification {
  readonly seq: number;
  /** Author of this exact seq, not the independently displayed preview. */
  readonly author: ThreadAuthor;
}

/** Paint-only change, independent of Entry replacement and scroll admission. */
export interface HighlightChange {
  readonly seq: number;
}

// TODO: Keep highlight pending state separate from content/auxiliary maps. Admit
// during motion without trim, regrouping, navigation or height changes. Resolve seq
// against mounted content, including Album members; absent targets never load a
// window just to highlight. This is a one-shot trigger: the target component owns
// animation replay and restoration of normal styling. No show/clear protocol or
// host-owned expiry timer; Angular component destruction ends its visual effect.
// Preserve repeated same-seq triggers across transactions; do not model delivery
// as a seq-only signal whose equality check silently suppresses animation replay.
// Successful navigation/initialization callbacks submit highlight changes; cancelled
// or superseded operations cannot publish them. Consume only applied change versions.

/** Pending input; spinner arrival stores data without scheduling ordinary admission. */
export type ChatboxChange =
  | QuotePreviewChange
  /** Absolute occupation including safe area, excluding keyboard lift. */
  | { readonly kind: 'composer-height'; readonly heightPx: number }
  | { readonly kind: 'highlight'; readonly change: HighlightChange }
  | { readonly kind: 'entry'; readonly change: EntryChange }
  | { readonly kind: 'spinner'; readonly change: SpinnerChange }
  | { readonly kind: 'activity'; readonly change: SendActivityChange }
  | { readonly kind: 'activity-result'; readonly change: ActivityResult }
  | { readonly kind: 'avatar-preference'; readonly showSelfAvatar: boolean }
  | { readonly kind: 'unread'; readonly seq: number | null }
  | { readonly kind: 'latest-seq'; readonly notification: LatestMessageNotification };

/** Display-level facts owned by conversation Chatbox, not a separate controller/provider.
 * This contract is not instantiated by the legacy Chatbox yet. */
export interface ChatboxDisplayState {
  /** Current applied position for this display; null means no unread divider.
   * An admitted unread next updates this value only with successful application. */
  unreadSeq: number | null;
  /** Applied preference, distinct from the latest pending preference change.
   * Seed from settings on construction; advance only with the applied transaction. */
  showSelfAvatar: boolean;
  /** Latest boundary already known by the applied display, excluding queued facts. */
  knownLatestItemSeq: number | null;
}

/** undefined means no pending update; { seq: null } explicitly removes divider. */
export type PendingUnreadChange = Extract<ChatboxChange, { kind: 'unread' }> | undefined;

export interface ChatboxChangeReceiver {
  /** Highlights request an immediate commonly admitted check, even during motion.
   * Spinner results await directional checks. Other changes coalesce at 100ms.
   * Active highlight animations block item transforms, not padding or highlights. */
  enqueueChange(change: ChatboxChange): void;
  /** Synchronously accumulate/validate padding and schedule its own 100ms check.
   * Both scroll-specific and ordinary checks apply and clear captured padding;
   * whichever runs first consumes it once. Never add it to the Entry change map. */
  requestPadding(change: PaddingChange): void;
  /** Mark ordinary two-sided inspection pending and internally coalesce its own
   * 100ms trim check. Callers never separately schedule a timer or invoke check. */
  markTrimNeeded(): void;
}

/** TODO: Implement in the conversation Chatbox's synchronous render owner.
 * Validate binding identity before accepting asynchronous producer notifications.
 * Keep ordinary Entry changes in a UUID-keyed map. Keep independent auxiliary
 * changes grouped by admission key and matched against Entry UUIDs. Spinner/ActivityEntry
 * are Entries in the same transform and rendering list, not raw message inputs.
 * Process only admitted keys; drop unmatched captured records for those keys after
 * the round, without deleting deferred keys or newer reentrant records.
 * Record repositioning need from change/element types during the transform.
 * Update strategies select their own group (and spinner direction). Preserve every
 * latest-message notification with its sender in an arrival-ordered array; never
 * collapse this buffer to max(seq). Padding deltas have a separate ordered list.
 * Unread is another latest-value change: seq sets this display's divider position,
 * null removes it. Distinguish pending null from no pending change. Consumption
 * updates the retained display boundary; transform derives divider placement on
 * every run. No divider-ready flag, cached divider Entry or direct DOM mutation.
 * Live conversation read progress must not silently move this display boundary.
 * Sending state is independent: conversation consumers and Chatbox observe it,
 * never make the sending owner depend on conversation projection. Chatbox submits
 * changes and retains local sending state without executing on enqueue. Activity ahead of the
 * applied knownLatestItemSeq is eligible during scroll animation; queued latest-seq
 * notifications do not advance that comparison boundary.
 * Chatbox alone subscribes to seq/author facts, then supplies sender counts and own
 * sending state to the data-driven ActivityEntry view. No component-owned seq subscription.
 * Model next-message facts as an independent auxiliary payload key; an empty array
 * means no update, not clearing accumulated facts. Final payload types remain TODO.
 * Change, padding and trim have separate pending state, checks and scheduling
 * handles (timers/microtasks); do not merge them into one total dirty flag or check.
 * markTrimNeeded internally coalesces its own 100ms trim check; requestPadding
 * independently coalesces its own 100ms padding check. Neither requires an extra
 * caller-side scheduling call. Non-loader, non-highlight changes share a third, change-owned
 * 100ms check, including avatar preference stored in a latest-value pending variable.
 * Capture that preference record with the transaction; clear only the consumed
 * version, retaining any replacement received during render. Apply it through the
 * transform, not component-local preference subscriptions or workspace recreation.
 * All change categories follow current + next, not a special preference override:
 * component-bound Entry/presentation data is current, not a duplicate host/context
 * presentation store. Enqueue writes next; checks own common admission only.
 * Each check enters transform at most once; transform captures eligible next using
 * current scroll state, including padding while ordinary changes remain pending. Successful application advances current and empties only the consumed
 * next records/versions/prefixes. Deferred/failed work and newer arrivals remain.
 * Empty next means no change, not a reset; false/null/empty replacement payloads
 * retain their explicit meanings. Preserve each category's map/ordered-list rules.
 * Loader-only transforms use current without consuming ordinary next preferences.
 * Initial construction seeds current explicitly; new Entries use current plus the
 * admitted next changes, never a live settings read or a preapplied current value.
 * Ordinary changes wait for their scheduled check. Spinner arrivals update the auxiliary
 * map and immediately recheck that scroll edge, without an ordinary check.
 * Share the padding consumer and render-transaction guard, not scheduling ownership.
 * Checks may run sequentially in the same frame; no forced RAF spacing is required.
 * Do not start a content transaction before prior render/positioning has completed.
 * Empty checks return; blocked checks retain work and resume on eligible lifecycle
 * events rather than polling. Binding abort cancels all three scheduling handles.
 * Padding, composer/keyboard/top-bar changes and viewport resize do not mark trim.
 * Every check requires active (visible), including scroll-specific padding checks.
 * Inactive checks retain pending changes, trim and additive padding in order.
 * Activation retries retained work through each owner's scheduling without clearing
 * queues or preapplying current heights. Deactivation first finishes running motion
 * at its stable endpoint and calculates final position; this is not queue consumption.
 * Callers do not test admission timing. Check validates lifecycle, render completion,
 * and reentry only; transform selects motion-eligible work. Retain deferred work
 * and retry on stability. Never consume padding before or after transform in check.
 * Do not recursively trim/render from render completion. Select only eligible work.
 * Capture structural maps consumed together in one batch. Matching/traversal and
 * item unmounting never delete changes. After successful application remove all
 * captured eligible records/versions (even unmatched UUIDs) and their pending markers.
 * Failed application retains the batch; scroll-ineligible records remain untouched. Never clear an entire map after rendering: a
 * reentrant producer may have replaced the same UUID with a newer payload.
 * Consume only the processed prefix of latest-message notifications; retain facts
 * received during the transaction. Both scroll-specific and ordinary checks consume
 * padding independently of Entry eligibility, applying and clearing only the captured
 * list prefix. A later scheduled check must not replay padding already consumed by
 * scroll; preserve new padding and unrelated pending trim/change work.
 * Remaining deferred/new work keeps dirty, without an immediate retry loop.
 * Ordinary changes wait during motion. Top/bottom scroll events inspect the shared
 * auxiliary map for the corresponding spinner change. Its three admission keys are
 * top spinner, bottom spinner and ActivityEntry; the dedicated directional transform
 * consumes only the selected spinner key, never ActivityEntry or the other spinner.
 * Inside transform, before mutation, compute the opposite-side trim boundary from
 * mounted DOM without mutating Entries or DOM. Apply the retained range, repair the opposite
 * edge spinner and apply the selected change in one transform and one render.
 * Any height change (gap, revoke, merge, ActivityEntry or other layout change) marks
 * a later trim check; do not calculate another boundary using stale pre-render
 * geometry. Deferred ordinary trim checks both ends only when scrolling is stable.
 * Padding uses an independent signed-delta list, not this change union. Producers
 * show overlays first, then report top/bottom pixel deltas. Consume during motion
 * inside transform without Entry scanning, rebuilding, rendering or trim when
 * padding-only. Combined work uses one positioning transaction, never duplicate
 * anchor compensation. Top/bottom div heights aggregate all
 * producers without source-specific state. Preserve queued work during loading.
 * Outer content adds only avoidance padding around the inner all-Entry container.
 * Inner content includes spinner/ActivityEntry and supplies trim geometry. Trim triggers past
 * 3 viewport heights per direction and retains complete Entries through the first
 * boundary reaching at least 2 viewport heights. Repair first/last padding and
 * spinner/avatar context. Measure integer layout heights, not transformed rectangles.
 * Apply DOM-anchor compensation without restarting or retargeting the player.
 * Geometry compensation never spends the player's remaining animation distance.
 * Each ActivityEntry request captures its current descending-order start boundary. Consume
 * only the latest facts covered by that request, not everything pending at response
 * time. Newer/uncovered seqs remain and generate the next ActivityEntry. Activity changes
 * are not consumed by the spinner-only directional transform.
 * Latest-seq facts are consumed at the final ActivityEntry decision; advancing the known
 * boundary does not unsubscribe Chatbox from conversation.
 */
