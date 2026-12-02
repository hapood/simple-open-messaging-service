import request from 'supertest';
import { expect } from 'vitest';
import type { MessagePublicationReceipt } from '../../shared/message-publication.js';
import type { MessageResponseDto } from '../../src/dto/response.dto.js';

/** Read a publication's canonical history projection when a test needs its body. */
export async function queryPublishedMessage(
  server: Parameters<typeof request>[0],
  token: string,
  receipt: MessagePublicationReceipt,
): Promise<MessageResponseDto> {
  const page = await request(server)
    .post('/api/v1/query-messages')
    .set('Authorization', `Bearer ${token}`)
    .send({
      threadId: receipt.threadId,
      after: receipt.seq - 1,
      through: receipt.seq,
      take: 1,
    });
  expect(page.body.code, JSON.stringify(page.body)).toBe(0);
  expect(page.body.data.messages).toHaveLength(1);
  const message = page.body.data.messages[0] as MessageResponseDto;
  expect(message).toMatchObject(receipt);
  return message;
}
