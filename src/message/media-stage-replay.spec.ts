import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { DatabaseService } from '../database/database.service.js';
import { ContentType } from '../database/enums.js';
import { LinkPreviewService } from '../link-preview/link-preview.service.js';
import { ThreadPreviewService } from './thread-preview.service.js';
import { MessageService } from './message.service.js';

async function fixture(existing: boolean) {
  const stage = {
    id: 41n,
    direction: 'OUTBOUND',
    messageId: null,
    threadId: 2,
    creatorAccount: 'alice',
    publisherNamespaceId: 0,
    contentType: 'FILE',
    content: '{"_quoteTargetSeq":7}',
    fileCnt: 1,
    status: 'pending',
    originDomain: null,
    expectedAuthorizationEpoch: null,
  };
  const messageLookup = vi.fn().mockResolvedValue(undefined);
  const update = vi.fn();
  const insert = vi.fn();
  const values = vi.fn(async () => {});
  insert.mockReturnValue({ values });
  const tx = { insert };
  const module = await Test.createTestingModule({
    providers: [
      MessageService,
      { provide: EventEmitter2, useValue: new EventEmitter2() },
      {
        provide: DatabaseService,
        useValue: {
          db: {
            query: {
              account: {
                findFirst: async () => ({ account: 'alice', namespaceId: 0 }),
              },
              message: { findFirst: messageLookup },
              pendingMedia: {
                findFirst: async () => (existing ? stage : undefined),
              },
            },
            update,
            transaction: async (
              work: (transaction: typeof tx) => Promise<void>,
            ) => work(tx),
          },
        },
      },
      { provide: LinkPreviewService, useValue: {} },
      { provide: ThreadPreviewService, useValue: {} },
    ],
  }).compile();
  onTestFinished(() => module.close());
  return {
    service: module.get(MessageService),
    update,
    insert,
    values,
    stage,
    messageLookup,
  };
}

describe('media stage admission without retry flags', () => {
  it('returns a publication receipt when the stage already committed', async () => {
    const s = await fixture(false);
    const receipt = { threadId: 2, seq: 17, clientMessageId: 'client-key' };
    s.messageLookup.mockResolvedValue({
      ...receipt,
      creatorAccount: 'alice',
      profileNamespaceId: 0,
      contentType: 'IMAGE',
    });
    // A FILE intent may have been detected and promoted to IMAGE.
    await expect(
      s.service.stageMedia(1, 2, ContentType.FILE, 'client-key'),
    ).resolves.toEqual({
      status: 'PUBLISHED',
      clientMessageId: 'client-key',
      message: receipt,
    });
    expect(s.insert).not.toHaveBeenCalled();
  });

  it.each([
    { threadId: 3 },
    { creatorAccount: 'other' },
    { contentType: 'PURE_TEXT' },
  ])('rejects a conflicting published identity: %j', async (conflict) => {
    const s = await fixture(false);
    s.messageLookup.mockResolvedValue({
      threadId: 2,
      seq: 17,
      clientMessageId: 'client-key',
      creatorAccount: 'alice',
      profileNamespaceId: 0,
      contentType: 'FILE',
      ...conflict,
    });
    await expect(
      s.service.stageMedia(1, 2, ContentType.FILE, 'client-key'),
    ).rejects.toThrow('invalid clientMessageId');
    expect(s.insert).not.toHaveBeenCalled();
  });
  it('reuses an existing stage without resetting state or rewriting its quote', async () => {
    const s = await fixture(true);
    await expect(
      s.service.stageMedia(1, 2, ContentType.FILE, 'client-key', 1, 9),
    ).resolves.toEqual({ status: 'STAGED', clientMessageId: 'client-key' });
    expect(s.update).not.toHaveBeenCalled();
    expect(s.insert).not.toHaveBeenCalled();
    expect(s.stage.content).toBe('{"_quoteTargetSeq":7}');
  });

  it('keeps quoteTargetSeq in the new argument position when creating a stage', async () => {
    const s = await fixture(false);
    await s.service.stageMedia(1, 2, ContentType.FILE, 'client-key', 1, 9);
    expect(s.values).toHaveBeenCalledWith(
      expect.objectContaining({
        clientMessageId: 'client-key',
        content: '{"_quoteTargetSeq":9}',
        fileCnt: 1,
      }),
    );
    expect(s.update).not.toHaveBeenCalled();
  });
});
