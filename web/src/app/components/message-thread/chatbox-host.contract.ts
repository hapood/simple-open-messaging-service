import type { Signal } from '@angular/core';
import type { ChatboxActiveInfo } from '../../services/chatbox-activation.service';

/** Common lifetime surface of distinct conversation/search/forward Chatbox types.
 * This is not a generic shell containing interchangeable scene implementations. */
export interface ChatboxHostRef {
  /** Immutable component type, available even while binding info is null. */
  readonly kind: 'chat' | 'advanced-search' | 'forward';
  /** Stable computed reference derived from this Chatbox's current binding.
   * Thread/content changes update the value; unbound means null. */
  readonly info: Signal<ChatboxActiveInfo | null>;
  /** Active means visible; dialogs do not introduce a second admission state. */
  readonly active: Signal<boolean>;
  /** Top dialog first, then local interaction state. True consumes this Back. */
  handleBack(): boolean;
  activate(): void;
  /** Finish running motion at its stable endpoint and calculate final position.
   * This does not check, apply or discard queued changes. Deactivate calls it before
   * hiding; it is distinct from activation's consumption of retained changes. */
  finishAnimation(): void;
  /** Finish motion, then clear global active only when its reference is this.info. */
  deactivate(): void;
  /** Abort binding work and relinquish active, retaining the rendered DOM. */
  unbind(): void;
  /** Terminal cleanup, including ownership-safe registration release. */
  destroy(): void;
}

// TODO: Implement separate conversation, search and forward Chatbox components.
// Each owns its typed content input, binding abort, activation registration and
// applicable source and relative player. Internal child decomposition is an implementation
// detail, not another mandatory scene lifecycle/configuration interface.
// Only conversation Chatboxes support cross-content pool reuse: when both the
// candidate and requested kind are chat, end the old binding and replace content
// capabilities. Search/forward candidates are destroyed and recreated even when
// their kind matches the requested kind. Incompatible types also require recreation.
// Same-content navigation keeps the existing binding/source/player.
// Active controls visibility, interaction and inert state; deactivation alone does
// not cancel a background tab's binding. Do not mirror active in frontSlotId.
// Unbind retains DOM without resetting display state. Angular owns child lifetime;
// retained views end on content replacement or explicit destruction, not motion end.
// Source owns queries; the relative player owns motion, not Entries or change dicts.
// Chatbox owns independent checks, stateful three-node traversal, DOM geometry,
// synchronous Angular rendering and relative positioning with reentry protection.
// Do not introduce a kernel installation or a replacement controller facade.
// Opening a dialog links its lifetime to the captured binding AbortSignal, not the
// binding object or threadId lookup. The ref exposes one derived signal: parent
// abort or local close invalidates it, without abort propagating back to the parent.
// Dialog async consumers check only ref.signal; do not mirror validity in booleans.
// Rebind aborts old work and clears old dialogs before initializing new content;
// do not deliver old dialog business results during replacement/destruction.
// Outbox/native task execution is independent of binding cancellation.

// TODO: Workspace owns ordered tab recovery descriptors and tab-to-Chatbox lookup.
// Pool owns only real refs and recency; no instance counters or state mirrors.
// Workspace finds its active Chatbox by comparing info references with global active.
// New-content pool reuse creates a new tab. Ordinary tab switching only activates.
// Explicit thread-list reopen updates the tab's initial read position, submits its
// display-boundary change and invokes the same jump method as internal navigation.
// Mounted seq: apply changes then scroll. Unmounted seq: reloadWindow through the
// existing source and Chatbox-owned rendering. Validate binding/navigation generations.
// Binding invokes the initial loadWindow; callbacks belong to that operation, not
// bind. loadWindow completes after application/render/positioning; scroll reports
// completed/cancelled. Successful callers may submit a one-shot highlight change.
// applyChanges has no independent completion callback or secondary scheduler.
// Initial display read position remains separate from live read acknowledgement.

// TODO: Only workspace show/hide has interruptible motion. Tab selection has no
// readiness or transition phase. Close/eviction/account reset explicitly destroy
// Chatboxes; host creation ownership must also release Angular ComponentRefs once.
// Composer visibility follows Workspace's target state immediately, including native
// surfaces: hidden hides now; shown reveals now when otherwise eligible. Never wait
// for motion completion or gate on animating/progress. Reversal uses the new target
// immediately; dialog and other eligibility restrictions still apply independently.
// Hiding is not resource cleanup: freeze outgoing composer presentation and retain text.
// File paste is an internal Chatbox dialog, not composer content: dialog destruction
// and Chatbox rebind release unsubmitted media. Pure text paste stays in composer;
// no Workspace paste store or paste-specific composer visibility policy.
// New-chat takeover owns normal old-context cleanup; repeated activation must not
// overwrite edits or cursor. Workspace final destruction first stops all owners,
// then performs idempotent leftover cleanup LAST. Old callbacks cannot clear a new
// owner's resources. Preserve the composer blur/save exit separately. No cube or
// DOM parking. Composer stays within the workspace region, positioned relative to
// it above Chatbox content; no app-global top layer, portal or anchor-position bridge.
// Avoidance combines Chatbox-issued requests with the existing global avoidance
// subscription. Clear each source independently; either hides the whole composer.
// Resize and internal dialogs use whole-composer avoidance with placeholder/reserve.
// Chatbox observes its dialog stack and requests avoidance while nonempty; only the
// last closure releases its request. Dialogs never command composer directly.
// This does not end the session or override Workspace target visibility.
// Avoidance retains session/draft and is distinct from disable or dismiss. Preserve
// current external event hookups; change only the internal contract/consumption.
// Dismiss ends composer session through the shared blur/save exit.
// Search/forward Chatboxes expose no send capability and dismiss composer.
// Composer remains a whole presentation surface moving with the keyboard; do not
// split native text input from Web toolbar/recording/upload controls. Keep current
// behavior contracts, media APIs and external event hookups unchanged. Their future
// redesign is undecided, not a requirement to introduce a new shared capability API.
// Preserve permissions, cancellation, picker identity and staged-media cleanup.
