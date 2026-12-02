import type { MessagePublicationReceipt } from '../../../../shared/message-publication';

/** A prepared part alone does not acknowledge publication of its message. */
export type UploadPartResult<T = unknown> =
  | { status: 'PREPARED'; result: T }
  | { status: 'PUBLISHED'; result: T; message: MessagePublicationReceipt };

export type UploadProgressHandler = (loaded: number, total: number) => void;
export type UploadPartIntent = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FILE';

/** Stable server identity. Progress is advisory; only server offsets authorize resumed writes. */
export interface UploadPartIdentity {
  clientMessageId: string;
  partId: string;
  position: number;
  intent: UploadPartIntent;
}
