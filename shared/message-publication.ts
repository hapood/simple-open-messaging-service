/** A committed local publication, not a history projection or a remote-delivery acknowledgement. */
export interface MessagePublicationReceipt {
  threadId: number;
  seq: number;
  clientMessageId: string;
}

/** Successful direct sends always identify the publication, including idempotent retries. */
export interface SendMessageResponse {
  message: MessagePublicationReceipt;
}

export type StageMediaResponse =
  | { status: 'STAGED'; clientMessageId: string }
  | {
      status: 'PUBLISHED';
      clientMessageId: string;
      message: MessagePublicationReceipt;
    };

export type SendCompletedResponse =
  | { clientMessageId: string; sent: false; completed: 0 }
  | {
      clientMessageId: string;
      sent: true;
      completed: number;
      message: MessagePublicationReceipt;
    };

export interface UploadSessionFields<TFileResult> {
  id: string;
  partId: string;
  position: number;
  originalName: string;
  mimeType: string;
  totalBytes: number;
  offset: number | null;
  chunkSize: number;
  errorReason?: string;
  result?: TFileResult;
}

/** Bytes being ready is not publication: only COMPLETED carries a message receipt. */
export type UploadSessionView<TFileResult = unknown> =
  UploadSessionFields<TFileResult> &
    (
      | { status: 'PENDING'; phase: 'UPLOADING' | 'COMPLETING' }
      | { status: 'FAILED' }
      | { status: 'COMPLETED'; message: MessagePublicationReceipt }
    );
