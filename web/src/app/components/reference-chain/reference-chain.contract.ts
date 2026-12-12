/**
 * Deferred reference-chain contracts; intentionally not wired into runtime code.
 *
 * TODO: Reuse data-layer Message and local/origin locator types without a data wrapper.
 * queryLocalReferenceChain(request, signal) reads only database messages and
 * gap/terminal evidence. Never fall back to network on a short local result.
 * queryServerReferenceChain(request, signal) queries the server and persists
 * independent target messages and gap/terminal evidence. Server-fetched main
 * messages also return their reference results keyed by the reference key.
 *
 * Requests contain threadId, anchor, includeSelf and take. Count self toward
 * take when included. Follow reference edges, not adjacent sequence numbers.
 * Return resolved targets or syncing/missing outcomes, plus hasMore. Loading
 * and failed are request states. Cache absence alone is not proof of missing.
 * Bound traversal and detect cycles; distinguish no-reference from missing.
 *
 * Only origin targets have synchronization gaps. Subscribe before requesting;
 * local seq lookups need no synchronization notifications. Target cache writes
 * must not claim coverage of surrounding history intervals.
 *
 * TODO: Implement preview processing in message components after the mainline.
 * The shared tomb directive only delivers notifications; it must not interpret
 * references, own preview state or emit replacement Changes.
 * Reuse the ordinary msg component for one-level preview presentation. Subscribe
 * to the target's tombs and updates; emit complete replacement Changes so the
 * owning Entry passes fresh previewData back into the component. A target tomb
 * changes preview state, never removes the referring outer message.
 * Temporary syncing presentation on a stale cache load is acceptable.
 */
export {};
