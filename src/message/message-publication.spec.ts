import { describe, expect, it, vi } from 'vitest';
import { MessageService } from './message.service.js';
import { messagePublicationReceipt } from './message-publication.js';
import { ContentType } from '../database/enums.js';

const receipt = {
  threadId: 9,
  seq: 12,
  clientMessageId: 'd24a91f9-7865-40e8-94a1-1301ea07f0bc',
};

describe('publication identity', () => {
  it('projects only the local publication coordinates', () => {
    const row = { ...receipt, id: 99n, content: 'not a history response' };
    expect(messagePublicationReceipt(row)).toEqual(receipt);
    expect(() =>
      messagePublicationReceipt({ ...receipt, clientMessageId: null }),
    ).toThrow('no clientMessageId');
  });

  it.each([false, true])(
    'validates ownership on the %s concurrent retry path',
    async (concurrent) => {
      for (const conflict of ['none', 'owner', 'thread']) {
        const published = {
          ...receipt,
          threadId: conflict === 'thread' ? 10 : 9,
          creator: { account: 'alice', namespaceId: 0 },
        };
        const lookup = vi.fn().mockResolvedValue(published);
        if (concurrent) lookup.mockResolvedValueOnce(null);
        const service = Object.assign(
          Object.create(MessageService.prototype) as MessageService,
          {
            findByClientMessageId: lookup,
            isAuthoredBy: vi.fn().mockResolvedValue(conflict !== 'owner'),
            previews: {
              commitMessage: vi
                .fn()
                .mockRejectedValue(
                  Object.assign(new Error('unique violation'), {
                    code: '23505',
                  }),
                ),
            },
          },
        );
        const send = service.writeMsgToThread(
          1,
          9,
          '{}',
          ContentType.PURE_TEXT,
          receipt.clientMessageId,
        );
        if (conflict === 'none') await expect(send).resolves.toEqual(published);
        else await expect(send).rejects.toThrow('invalid clientMessageId');
      }
    },
  );
});
