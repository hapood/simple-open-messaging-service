import type { Signal } from '@angular/core';
import type { ChatboxActiveInfo } from '../../services/chatbox-activation.service';

/** Host lifetime is independent of a particular binding's cancellation signal. */
export interface ChatboxBinding {
  readonly signal: AbortSignal;
}

/** Public lifetime commands for a type-specific Angular host owned by the pool.
 * Same-type content can replace a binding/scene; a different type needs a new host.
 * Domain-specific binding inputs belong to typed host capabilities, not this base. */
export interface ChatboxHostRef {
  /** Stable computed signal derived from the current binding; null while unbound.
   * Updating the bound thread/content updates info automatically. Global activation
   * stores this exact reference; no registration-owned info setter or copied state. */
  readonly info: Signal<ChatboxActiveInfo | null>;
  readonly active: Signal<boolean>;
  /** Release active only when the global signal reference is this host's info.
   * Background tabs keep their binding and scene. */
  deactivate(): void;
  // TODO: Define type-specific bind(context) commands. Same content navigates
  // without rebinding; different same-type content aborts the old binding and
  // replaces its Angular scene. Never reuse source/kernel across bindings.
  /** End binding work, retain mounted presentation: this is preDestroy. */
  unbind(): void;
  /** Claim global ownership; activating the current owner is idempotent. */
  activate(): void;
  /** Terminal cleanup. Workspace then destroys the owning Angular ComponentRef. */
  destroy(): void;
}

/** A scene is an Angular child component, not another renderer or display list.
 * Its binding creates/owns source and kernel as separate capabilities. */
export interface ChatboxSceneBinding extends ChatboxBinding {
  readonly active: Signal<boolean>;
}

/** TODO: Implement these contracts on the reusable type-specific host.
 * - Host projects its active signal to its own z-index, visibility and inert
 *   state. Active is front/visible/interactive; inactive is behind/hidden/inert.
 *   Losing activation does not abort binding or cancel component subscriptions.
 *   Do not mirror ownership in workspace frontSlotId/pane-fg state.
 * - Keep workspace exit motion separate from sibling deactivation. Non-tab exit
 *   retains the last presentation for the outer wrapper's animation even after
 *   unbind relinquishes activation; this grants no interaction or business work.
 * - Host owns one registration for its lifetime. unbind deactivates it; only
 *   terminal destruction releases it. The pool must not register a second owner.
 * - Construct one scene binding with one AbortController; source/kernel/header
 *   consumers share its signal. The generic binding has no threadId.
 * - Keep scene configuration domain-specific: direct/group conversation identity,
 *   forward snapshot/access parameters, or search scope/query. Do not invent a
 *   fake threadId or a universal source interface containing unsupported methods.
 * - Ordinary chat may share a scene implementation for direct/group variants.
 * - Scene Angular components own header and the synchronous render transaction:
 *   build/applyChanges -> detectChanges -> rendered, with reentry protection.
 * - Kernel owns Entry/geometry/scroll state; source owns queries. Kernel never
 *   subscribes to source. Angular @for tracks Entry renderId and owns children.
 * - unbind aborts once without clearing the exiting DOM or resetting viewport.
 *   Rebinding creates a fresh scene component and capabilities; aborted instances
 *   never revive. Retain the aborted scene view until replacement or host destroy,
 *   then let Angular destroy it. Only the outer host element is reused.
 * - Keep native/outbox execution independent of host binding cancellation.
 */

/** TODO: Replace WorkspacePanel and slot-based wrapper inputs as one migration.
 * Workspace stores ordered tab descriptors and a tab-to-actual-host-ref map only.
 * Do not copy host active/bound/destroyed state or allocate numeric instance IDs.
 * If capacity eviction remains, keep recency in a separate pool policy, not host data.
 * Find this pool's active host by comparing host.info with global active reference;
 * no activePanel cache, selected-tab inference or broadcast deactivation.
 * Tab switch is synchronous: find/create, bind idempotently, activate, then apply
 * scene-local navigation. No readiness callback or initializing/idle phase.
 * Only workspace show/hide animation is interruptible and owns motion state.
 * Close/eviction/account reset explicitly destroy hosts; animation completion never
 * does. Migrate slots/frontSlotId, panelReady/workspaceReady and retained-pane inputs
 * together with the Angular host outlet before deleting the transitional pool.
 */

/** TODO: Workspace owns navigation composition, host lookup and activation.
 * Scenes emit open intents; they never select/open another host themselves.
 * Scene-local positioning commands are separate from bind().
 * Reopening an already bound instance activates and navigates without teardown.
 * Explicit thread-list reopen updates the existing tab's initial read position,
 * submits a scene display read-position change, then shares the scene-local jump
 * method. Ordinary tab switching only activates and does not submit that change.
 * Mounted target: apply admitted changes before scrolling. Unmounted target:
 * reloadWindow on the existing source/kernel, never recreate them just to jump.
 * A new-content same-type host reuse creates a new tab, not a retargeted old tab.
 * For a mounted unread target, update boundary and pending navigation, mark dirty,
 * then animate after the next admitted render with the target at 50% viewport
 * height (clamped to scroll bounds). For an unmounted target, query/build a new
 * window; validate both binding cancellation and navigation request generation.
 * Preserve the entry-time unread boundary separately from live read progress.
 * Do not add a navigation-completion Promise or another rendering scheduler.
 *
 * Composer attaches with current draft/context when active ownership changes;
 * repeated activation does not reattach. Save the previous draft before switching
 * or dismissing. No cube flip or DOM parking. Workspace owns disable/avoidance;
 * dismiss ends the composer session, distinct from host unbind/preDestroy.
 * Disabled/read-only/blocked/selection states gate editing, not context updates.
 * Non-composing scenes dismiss composer and expose no send capability.
 */
