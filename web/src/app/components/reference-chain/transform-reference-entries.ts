import type { CbTransform } from '../../lib/chat-box/chat-box-scroller';

/**
 * Deferred reference-tab transform, injected by its host through CbOptions.
 * TODO: Adopt the settled raw-message and origin-gap contracts before implementing.
 * Preserve reference-chain order, Entry identity and replacement anchor continuity.
 * Render origin synchronization gaps without merging them with interval gaps or
 * spinners. Do not aggregate reference nodes into ordinary chat albums.
 * Resolve changes and presentation in the same forward walk, not a second pass.
 */
export const transformReferenceEntries: CbTransform = () => {
  throw new Error('TODO: implement reference-chain Entry transform');
};
