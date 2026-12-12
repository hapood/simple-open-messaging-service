import type { Message } from '../../services/model';

/** Existing left-open/right-closed server coverage, passed through by the source. */
export interface ServerGap {
  kind: 'serverGap';
  left: number;
  right: number;
  state: 'SERVER_PENDING' | 'SERVER_UNAVAILABLE';
}

/** Source output: raw messages or server gaps, without a data/message wrapper. */
export type MessageInput = Message | ServerGap;

/**
 * Migration entry points (intentionally no legacy DTO aliases):
 * TODO source: implement raw history queries with durable tomb checks and explicit
 * page hasMore evidence. Never introduce message wrappers or profile presentation.
 * TODO transform/kernel: accept MessageInput, retain raw Message members in Entries,
 * and compute only Entry identity, grouping and neighbour presentation.
 * TODO message components: consume Message; parse content locally using existing
 * content tools. Names and avatars own their subscriptions; no source projection.
 * TODO gap/spinner: use ServerGap and MessageInput payloads for deferred tomb handling.
 * TODO Album: consume actual message attachments and keep only component-local
 * layout rectangles/cells. Do not recreate the removed media-resource DTO.
 * TODO viewer: emit filtered seqs/selectedSeq; Chatbox adds binding.threadId.
 * The viewer queries raw messages and derives its own slides from their attachments;
 * share attachment parsing only, not a second message/media presentation model.
 * TODO quote: use the deferred reference-chain capability, not the old quote DTO.
 * TODO forward snapshots: define their real snapshot input explicitly; never invent
 * a live threadId or restore the removed display-message model for compatibility.
 */
