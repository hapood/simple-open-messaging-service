import type { ChatboxSceneBinding } from './chatbox-host.contract';

/** Implemented by an Angular scene component, not a renderer adapter.
 * Configuration and content-position types belong to each scene domain. The host never
 * interprets them and never substitutes a different content identity in place. */
export interface ChatboxSceneRef<Configuration, PositionTarget> {
  /** Called once for this scene instance. A later host binding creates a new scene
   * instance and new source/kernel capabilities, not a reset of this instance. */
  bind(configuration: Configuration, binding: ChatboxSceneBinding): void;
  /** Position this scene's own content. Workspace owns navigation composition,
   * host selection and activation; this command never opens or selects a host. */
  position(target: PositionTarget): void;
}

/** TODO: Compose the ordinary-conversation scene from existing production code.
 * - Own conversation provider, header, HttpItemSource and kernel here, with the
 *   shared binding signal and the host registration's read-only active signal.
 * - Move viewport/content and Entry @for together with the synchronous render
 *   transaction. The outer host element remains mounted across bindings.
 * - Keep source/query subscriptions in the scene, never in the kernel.
 * - Keep direct/group differences in conversation capabilities, not duplicated
 *   renderer implementations. Composer send intents use captured conversation
 *   identity; outbox admission/execution outlives the scene binding.
 * - Keep selection Map in the scene's chat presentation owner and pass it into
 *   Entry construction. Do not put another selection store in the outer host.
 * - Abort cancels scene work but does not destroy its Angular view. The host keeps
 *   the inert scene view for exit presentation; Angular destroys it on replacement
 *   or final host destruction. Do not manually destroy Entry children.
 * - Keep header subscriptions and actions binding-scoped. A late header/query
 *   result must not publish into a later binding on the same host.
 */

/** TODO: Forward scene owns authorized snapshot loading. Nested-open intents
 * are emitted to workspace, which composes navigation and selects the target host.
 * Preserve root access context and closure; snapshot identity is not an ordinary
 * conversation seq. Do not expose ordinary-history watch or send capabilities.
 * Search scene owns query/scope and emits result-open intents to workspace.
 * Sparse result membership does not prove continuous history coverage. Workspace
 * selects the ordinary-conversation host and delivers its positioning target.
 * Keep scene-specific contracts beside those scenes.
 */
