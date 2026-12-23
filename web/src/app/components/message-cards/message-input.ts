import type { QuotePreviewData } from '../../lib/chat-box/chatbox-entry.contract';
import type { SourceMessage } from '../message-thread/source-message';

/** Existing left-open/right-closed server coverage, passed through by the source. */
export interface ServerGap {
  kind: 'serverGap';
  left: number;
  right: number;
  state: 'SERVER_PENDING' | 'SERVER_UNAVAILABLE';
}

/** Source output: decoded messages or server gaps, without a data/message wrapper. */
export type MessageInput =
  | (SourceMessage & { readonly previewData?: QuotePreviewData })
  | ServerGap;

/**
 * Source decodes content; the repository page transaction owns tomb suppression.
 * Entries own identity and grouping. Components own profile subscriptions.
 * TODO Album: consume actual message attachments and keep only component-local
 * layout rectangles/cells. Do not recreate the removed media-resource DTO.
 * TODO viewer: emit filtered seqs/selectedSeq; Chatbox adds binding.threadId.
 * The viewer queries decoded messages and derives its own slides from their attachments;
 * share attachment parsing only, not a second message/media presentation model.
 * TODO quote: use the deferred quote-chain capability, not the old quote DTO.
 * TODO forward snapshots: define their real snapshot input explicitly; never invent
 * a live threadId or restore the removed display-message model for compatibility.
 */
