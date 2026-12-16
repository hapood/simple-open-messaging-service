/** Presentation capacity, enforced here while transforming adjacent messages. */
export const ALBUM_MAX = 6;

/**
 * TODO: Implement the agreed Entry/message/Change transform, not a batch mapper.
 * - Derive self while constructing Entry presentation from the admitted global
 *   SessionStateService account. Compare author account and identity namespaceId;
 *   never substitute profileNamespaceId, query profiles or cache a second session.
 *   Source messages remain unchanged and carry no source-generated isSelf flag.
 * - Update the middle item using previous/current/next context; previous and next
 *   may be null. Keep the processed predecessor and one-item lookahead in this
 *   forward walk, not a second scan or a two-item-only merge contract.
 * - Spinner changes carry fixed request direction and the captured adjacent
 *   end/start boundary. Compare with current neighbours; asynchronous results
 *   cannot assume the original neighbour is still mounted. Page items/hasMore
 *   suffice; remaining intervals are gaps in 3dot results, not extra coverage
 *   metadata. Fixed-direction spinner results extend the mounted edge without
 *   creating joining gaps. hasMore creates the next same-direction edge spinner
 *   for continued loading; explicit server gaps in raw items remain separate. Mounted gaps
 *   own their requests and later payload replacement.
 *   Empty pages alone are not terminal evidence.
 * - Merge gaps only when older.right === newer.left and their states match.
 *   Preserve (left, right] coverage; never bridge a known message or mix pending
 *   and unavailable intervals. Keep this decision in the transform itself.
 * - Never merge a gap with a spinner, including at either window edge. A server
 *   gap retains its interval/state and never becomes an edge-loader Entry.
 * - Merge IMAGE/VIDEO content only for the same creator, with neither message
 *   carrying a quote, up to ALBUM_MAX media members. AUDIO stays standalone.
 *   Expand affected album Entries into their source messages so membership can
 *   move to the following Entry when capacity is reached; do not treat an old
 *   presentation album as one indivisible source message.
 * - Never merge content across the unread boundary, including when the exact
 *   unread message was deleted. Preserve source member order and uuid continuity.
 * - Compute compact/avatar/date presentation from final neighbours during this
 *   walk; never reconstruct a second Entry list from rendered rows afterward.
 *   Preserve text-only compact sender runs and system/gap grouping boundaries.
 *   Reuse grouping/date primitives where applicable, deriving identity and time
 *   from raw messages rather than removed display DTOs. Date presentation remains
 *   message-owned, including retained timestamps for mounted deletion notices.
 * - Produce complete Entries with uuid/member ownership immediately, without a parallel members array.
 * - Resolve the positioning uuid during replacement, including remove and empty output.
 * - Insert unread and edge-loader Entries during this walk, not in post-processing passes.
 */
// Implement these rules in the owning component's traversal method. It reads
// registered change dicts and component state directly, keeps processed previous /
// current / one lookahead, and produces the list once. No injectable placeholder.
