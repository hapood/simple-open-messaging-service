import type { MessagePublicationReceipt } from '../../shared/message-publication.js';

/** Select only the public coordinates; never expose a database ID or a history snapshot. */
export function messagePublicationReceipt(message: {
  threadId: number;
  seq: number;
  clientMessageId: string | null;
}): MessagePublicationReceipt {
  if (!message.clientMessageId) {
    throw new Error('published client message has no clientMessageId');
  }
  return {
    threadId: message.threadId,
    seq: message.seq,
    clientMessageId: message.clientMessageId,
  };
}
