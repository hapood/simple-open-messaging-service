import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { MessageController } from './message.controller.js';
import {
  ForwardMode,
  SendContactCardDto,
  SendForwardDto,
  SendMediaDto,
  SendMessageDto,
} from '../dto/message.dto.js';
import { ContentType } from '../database/enums.js';

const clientMessageId = 'd24a91f9-7865-40e8-94a1-1301ea07f0bc';
const receipt = { threadId: 9, seq: 12, clientMessageId };
function setup() {
  const published = {
    ...receipt,
    creator: { account: 'alice', namespaceId: 0 },
    contentType: ContentType.PURE_TEXT,
    content: '{"text":"hello"}',
    id: 999n,
  };
  const messageService = {
    findByClientMessageId: vi.fn().mockResolvedValue(null),
    isAuthoredBy: vi.fn().mockResolvedValue(true),
    writeMsgToThread: vi.fn().mockResolvedValue(published),
    stageMedia: vi
      .fn()
      .mockResolvedValue({ status: 'STAGED', clientMessageId }),
  };
  const controller = Object.assign(
    Object.create(MessageController.prototype) as MessageController,
    {
      messageService,
      threadAccess: { assertP2PWritable: vi.fn() },
      userQuota: { assertCanSend: vi.fn() },
      participantService: { getBlockedPeers: vi.fn().mockResolvedValue([]) },
      linkPreview: {
        consumeGeneration: vi
          .fn()
          .mockReturnValue({
            url: 'https://example.com/',
            title: 'Example',
            description: '',
          }),
        finishGeneration: vi.fn(),
      },
      forwardBundles: {
        prepareDirectMessage: vi
          .fn()
          .mockResolvedValue({
            content: '{"text":"hello"}',
            contentType: ContentType.PURE_TEXT,
          }),
        prepareFromMessages: vi
          .fn()
          .mockResolvedValue({ content: '{}', assets: [] }),
      },
    },
  );
  const req = {
    user: { userId: 1 },
    threadAccess: {
      threadType: 'P2P',
      friendshipActive: true,
      membershipActive: true,
      participant: {},
    },
  } as Parameters<MessageController['sendMessage']>[0];
  return { controller, req, messageService, published };
}

describe('message publication response contract', () => {
  it('returns only a receipt for a new text send', async () => {
    const s = setup();
    await expect(
      s.controller.sendMessage(s.req, {
        threadId: 9,
        content: '{"text":"hello"}',
        clientMessageId,
      }),
    ).resolves.toEqual({ message: receipt });
    expect(s.messageService.writeMsgToThread).toHaveBeenCalledOnce();
  });

  it('returns a receipt for a new LINK send', async () => {
    const s = setup();
    await expect(
      s.controller.sendMessage(s.req, {
        threadId: 9,
        content: 'generation',
        contentType: ContentType.LINK,
        clientMessageId,
      }),
    ).resolves.toEqual({ message: receipt });
    expect(s.messageService.writeMsgToThread).toHaveBeenCalledOnce();
  });

  it.each([ContentType.PURE_TEXT, ContentType.LINK])(
    'replays %s without rebuilding content',
    async (contentType) => {
      const s = setup();
      s.messageService.findByClientMessageId.mockResolvedValue({
        ...s.published,
        contentType,
      });
      await expect(
        s.controller.sendMessage(s.req, {
          threadId: 9,
          content: '{}',
          contentType,
          clientMessageId,
        }),
      ).resolves.toEqual({ message: receipt });
      expect(s.messageService.writeMsgToThread).not.toHaveBeenCalled();
    },
  );

  it.each([ForwardMode.DIRECT, ForwardMode.HISTORY])(
    'returns a receipt for a new %s forward',
    async (mode) => {
      const s = setup();
      await expect(
        s.controller.sendForward(s.req, {
          threadId: 9,
          sourceMessages: [{ threadId: 3, seq: 7 }],
          mode,
          clientMessageId,
        }),
      ).resolves.toEqual({ message: receipt });
    },
  );

  it('replays contact cards with the same receipt', async () => {
    const s = setup();
    s.messageService.findByClientMessageId.mockResolvedValue({
      ...s.published,
      contentType: ContentType.CONTACT_CARD,
    });
    await expect(
      s.controller.sendContactCard(s.req, {
        threadId: 9,
        target: { account: 'bob', namespaceId: 0, profileRev: 0 },
        clientMessageId,
      }),
    ).resolves.toEqual({ message: receipt });
    expect(s.messageService.writeMsgToThread).not.toHaveBeenCalled();
  });

  it.each(['owner', 'thread'])(
    'rejects a forward retry with a conflicting %s',
    async (conflict) => {
      const s = setup();
      s.messageService.findByClientMessageId.mockResolvedValue({
        ...s.published,
        threadId: conflict === 'thread' ? 10 : 9,
      });
      s.messageService.isAuthoredBy.mockResolvedValue(conflict !== 'owner');
      await expect(
        s.controller.sendForward(s.req, {
          threadId: 9,
          sourceMessages: [],
          mode: ForwardMode.HISTORY,
          clientMessageId,
        }),
      ).rejects.toThrow('invalid clientMessageId');
    },
  );

  it.each(['STAGED', 'PUBLISHED'] as const)(
    'preserves the %s media stage outcome',
    async (status) => {
      const s = setup();
      const result =
        status === 'STAGED'
          ? { status, clientMessageId }
          : { status, clientMessageId, message: receipt };
      s.messageService.stageMedia.mockResolvedValue(result);
      await expect(
        s.controller.sendMedia(s.req, {
          threadId: 9,
          contentType: ContentType.FILE,
          clientMessageId,
        }),
      ).resolves.toEqual(result);
    },
  );
});

describe('mandatory client send identity', () => {
  const requests = [
    [SendMessageDto, { threadId: 9, content: '{"text":"hello"}' }],
    [SendMessageDto, { threadId: 9, content: '{}', contentType: 'LINK' }],
    [
      SendContactCardDto,
      {
        threadId: 9,
        target: { account: 'bob', namespaceId: 0, profileRev: 0 },
      },
    ],
    [SendForwardDto, { threadId: 9, sourceMessages: [], mode: 'HISTORY' }],
    [SendMediaDto, { threadId: 9, contentType: 'FILE' }],
  ] as const;
  for (const [Dto, body] of requests) {
    it(`${Dto.name} requires a UUID (${JSON.stringify(body)})`, async () => {
      for (const value of [undefined, null, '', 'not-a-uuid']) {
        const errors = await validate(
          plainToInstance(Dto as new () => object, {
            ...body,
            clientMessageId: value,
          }),
        );
        expect(
          errors.some((error) => error.property === 'clientMessageId'),
        ).toBe(true);
      }
      expect(
        await validate(
          plainToInstance(Dto as new () => object, {
            ...body,
            clientMessageId,
          }),
        ),
      ).toEqual([]);
    });
  }
});
