import { threadFeedSnapshot } from './thread-feed.test-helper';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMessageDeletionMarker } from '../../../../shared/message-tomb';
import { BrowserClientStorage } from './browser-client-storage';
import { ClientStorage } from './client-storage';
import { provideClientStorage } from './client-storage.provider';
import { MessageRepository } from './message-repository.service';
import type { Message } from './model';
import { STATE_FEED_WORKER_FACTORY } from './platform/browser-storage-worker.provider';
import { createSessionCacheDescriptor } from './session/session-identity';

function message(seq: number): Message {
  return {
    seq,
    originSeq: null,
    threadId: 42,
    namespaceId: 0,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 1,
    creator: { account: 'alice', namespaceId: 0 },
    contentType: 'PURE_TEXT',
    content: JSON.stringify({ text: `m${seq}` }),
    createdAt: seq,
    updatedAt: seq,
    isDeleted: false,
    localState: 'READY',
  };
}

describe('MessageRepository page transactions', () => {
  let storage: BrowserClientStorage;
  let repo: MessageRepository;
  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideClientStorage(),
        { provide: STATE_FEED_WORKER_FACTORY, useValue: () => null },
      ],
    });
    const value = TestBed.inject(ClientStorage);
    if (!(value instanceof BrowserClientStorage))
      throw new Error('Expected browser storage');
    storage = value;
    storage.bindSessionCache(createSessionCacheDescriptor());
    await storage.openForUser('1');
    repo = TestBed.inject(MessageRepository);
  });
  afterEach(async () => {
    await storage.closeAndDelete('1');
  });

  it.each(['USER_RETRACTION', 'MODERATION_REMOVAL'] as const)(
    'keeps %s authoritative over a late page, including the committed result',
    async (type) => {
      await storage.mergeThreadStates([
        threadFeedSnapshot(42, {
          publisherNamespaceId: 0,
          profileAccount: 'alice',
          profileRev: 1,
        }),
      ]);
      const rows = [message(10), message(11)];
      await storage.putCachedMessages([rows[0]]);
      await storage.applyDeletedMessages(
        42,
        [
          {
            threadId: 42,
            messageSeq: 10,
            deletionSeq: 9,
            type,
            createdAt: 100,
            updatedAt: 100,
          },
        ],
        9,
      );
      const result = await repo.commitMessagePage({
        threadId: 42,
        scan: { left: 9, right: 11 },
        gaps: [],
        messages: rows,
      });
      expect(result.messages).toEqual([rows[1]]);
      expect(await repo.queryCachedMessages(42, 'asc', 10)).toEqual(
        result.messages,
      );
      expect(await repo.getMessageRanges(42)).toEqual(result.ranges);
      expect(await storage.getDeletedHwm(42)).toBe(9);
      expect(await (await storage.db()).get('messages', [42, 10])).toEqual(
        createMessageDeletionMarker(42, 10, type),
      );
    },
  );

  it('rolls back messages, coverage and head together when the head cannot be written', async () => {
    await expect(
      repo.commitMessagePage({
        threadId: 42,
        scan: { left: 9, right: 10 },
        messages: [message(10)],
        gaps: [],
        messageEndSeq: 10,
      }),
    ).rejects.toThrow('missing thread');
    expect(await repo.queryCachedMessages(42, 'asc', 10)).toEqual([]);
    expect(await repo.getMessageRanges(42)).toEqual([]);
    await expect(repo.getMessageEndSeq(42)).rejects.toThrow('missing thread');
  });
});
