import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { QueryMessagesDto, SendMessageDto } from './message.dto.js';

function dto(contentType: string): SendMessageDto {
  return Object.assign(new SendMessageDto(), {
    threadId: 1,
    clientMessageId: 'b3f4a1e2-1c2d-4e3f-8a9b-0c1d2e3f4a5b',
    content: '{"text":"hello"}',
    contentType,
  });
}

describe('SendMessageDto', () => {
  it.each(['PURE_TEXT', 'LINK'])('allows direct-send type %s', async (type) => {
    expect(await validate(dto(type))).toHaveLength(0);
  });

  it('requires a valid client send-idempotency UUID', async () => {
    for (const clientMessageId of [undefined, 'invalid']) {
      const value = Object.assign(dto('PURE_TEXT'), { clientMessageId });
      expect(await validate(value)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ property: 'clientMessageId' }),
        ]),
      );
    }
  });

  it.each(['IMAGE', 'FILE', 'VIDEO', 'AUDIO'])(
    'rejects media type %s because media must use the staged upload flow',
    async (type) => {
      expect(await validate(dto(type))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ property: 'contentType' }),
        ]),
      );
    },
  );
});

describe('QueryMessagesDto cursors', () => {
  it('accepts safe integer range cursors', async () => {
    const value = Object.assign(new QueryMessagesDto(), {
      threadId: 1,
      take: 20,
      after: 10,
      through: 30,
    });
    expect(await validate(value)).toHaveLength(0);
  });

  it('rejects a negative cursor', async () => {
    const value = Object.assign(new QueryMessagesDto(), {
      threadId: 1,
      take: 20,
      before: -1,
    });
    expect(await validate(value)).toEqual(
      expect.arrayContaining([expect.objectContaining({ property: 'before' })]),
    );
  });
});
