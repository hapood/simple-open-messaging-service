import type { MessagePublicationReceipt } from '../../../../shared/message-publication';

/** Validate publication identity before retiring a durable send intent. */
export function assertPublicationReceipt(
  value: unknown,
  clientMessageId?: string,
  threadId?: number,
): asserts value is MessagePublicationReceipt {
  const receipt = value as MessagePublicationReceipt | undefined;
  if (
    !receipt ||
    !Number.isSafeInteger(receipt.threadId) ||
    receipt.threadId <= 0 ||
    !Number.isSafeInteger(receipt.seq) ||
    receipt.seq <= 0 ||
    typeof receipt.clientMessageId !== 'string' ||
    !receipt.clientMessageId ||
    (clientMessageId !== undefined && receipt.clientMessageId !== clientMessageId) ||
    (threadId !== undefined && receipt.threadId !== threadId)
  ) {
    throw new Error('Invalid message publication receipt');
  }
}
