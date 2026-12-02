import { firstValueFrom } from 'rxjs';
import { MessageRepository } from '../app/services/message-repository.service';
import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { CbItem } from '../app/lib/chat-box/chat-box-scroller';
import type { ChatItemData } from '../app/components/message-cards/chat-item';
import { MockItemSource } from '../app/pages/chatbox-playground/http-item-source.mock';
import type { ConversationItem } from '../app/services/model';
import { createGroupConversation } from '../app/services/model';
import { serializeUserMention } from '../app/lib/message-entity';
import { stringifyTextMessageContent } from '../../../shared/text-message-content';
import {
  PLAYGROUND_TEAM_THREAD_ID,
  PlaygroundSocialState,
} from './playground-social-state';
import { PlaygroundMessageThreadAdapter } from './playground-message-thread.adapter';

/** The adapter injects the shared social state, so specs resolve it through the
 *  injector instead of plain construction. */
function makeAdapter(): PlaygroundMessageThreadAdapter {
  return TestBed.inject(PlaygroundMessageThreadAdapter);
}

describe('PlaygroundMessageThreadAdapter', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MessageRepository,
          useValue: { applyThreadContentHead: vi.fn() },
        },
      ],
    });
  });

  it('publishes scan coverage after mock history fetch, never on POST, and rejects replaced sources', async () => {
    const adapter = makeAdapter();
    adapter.itemCount.set(10);
    adapter.sourceLatency.set(0);
    adapter.confirmDelay.set(0);
    adapter.opponentPushCount.set(0);
    const committed = vi.fn();
    const source = adapter.createSource(
      { threadId: 1 } as ConversationItem,
      0,
      {
        onNewerAvailable: vi.fn(),
        onHistoryIntervalStarted: () => committed,
      },
    ) as MockItemSource;
    let release!: () => void;
    source.beforeHistoryScan = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    await adapter.sendIntent({
      threadId: 1,
      clientMessageId: 'interval',
      item: { type: 'PURE_TEXT', content: 'scan' },
    });
    expect(committed).not.toHaveBeenCalled();
    const result = firstValueFrom(source.requestNewer(10, 50));
    await vi.waitFor(() => expect(release).toBeDefined());
    release();
    expect((await result).kind).toBe('items');
    expect(committed).toHaveBeenCalledExactlyOnceWith(10, 11);
    committed.mockClear();
    source.beforeHistoryScan = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const oldScan = source.loadWindow({ kind: 'latest', count: 50 });
    adapter.createSource({ threadId: 1 } as ConversationItem, 0);
    release();
    await oldScan;
    expect(committed).not.toHaveBeenCalled();
    source.destroy();
  });
  it('shares withdrawal facts with live observers and replacement sources without a database', async () => {
    const adapter = makeAdapter();
    adapter.sourceLatency.set(0);
    const conversation = createGroupConversation({
      threadId: PLAYGROUND_TEAM_THREAD_ID,
      account: '!playground',
      publisherNamespaceId: 0,
      profileRev: 1,
    });
    const callbacks = { onNewerAvailable: () => {}, onMediaStatus: () => {} };
    const source = adapter.createSource(conversation, 0);
    const items = await source.loadWindow({ kind: 'latest', count: 20 });
    const seq = items.find((item) => item.data.type === 'msg')!.id;
    const event = vi.fn();
    const subscription = adapter.deletedLive$.subscribe(event);
    expect(
      await adapter.getMessageDeletions(conversation.threadId, [seq]),
    ).toEqual([]);
    await firstValueFrom(
      adapter.withdrawMessage({ threadId: conversation.threadId, seq }),
    );
    await firstValueFrom(
      adapter.withdrawMessage({ threadId: conversation.threadId, seq }),
    );
    const fact = { seq, type: 'USER_RETRACTION' };
    expect(event).toHaveBeenCalledExactlyOnceWith({
      threadId: conversation.threadId,
      deletions: [fact],
    });
    expect(
      await adapter.getMessageDeletions(conversation.threadId, [seq, seq]),
    ).toEqual([fact]);
    expect(await adapter.getMessageDeletions(-999, [seq])).toEqual([]);
    expect(
      await adapter.getMessageDeletions(conversation.threadId, []),
    ).toEqual([]);
    const replacement = adapter.createSource(conversation, 0);
    expect(
      (await replacement.loadWindow({ kind: 'latest', count: 20 })).some(
        (item) => item.id === seq,
      ),
    ).toBe(false);
    subscription.unsubscribe();
    source.destroy?.();
    replacement.destroy?.();
  });

  it('delivers live ticker messages into the open group source with parsed mentions', () => {
    const state = TestBed.inject(PlaygroundSocialState);
    state.initialize();
    const adapter = makeAdapter();
    const source = adapter.createSource(
      createGroupConversation({
        threadId: PLAYGROUND_TEAM_THREAD_ID,
        account: '!playground',
        publisherNamespaceId: 0,
        profileRev: 1,
      }),
      0,
    ) as MockItemSource;
    const pushed: CbItem<ChatItemData>[][] = [];
    vi.spyOn(source, 'pushLive').mockImplementation((items) =>
      pushed.push(items),
    );

    const sender = state.rosters.get(PLAYGROUND_TEAM_THREAD_ID)![0];
    state.groupLive$.next({
      threadId: PLAYGROUND_TEAM_THREAD_ID,
      seq: 101,
      sender,
      contentType: 'PURE_TEXT',
      content: stringifyTextMessageContent({
        text: `${serializeUserMention('You', 0, 'me')} ping`,
      }),
      createdAtMs: Date.now(),
    });

    expect(pushed).toHaveLength(1);
    const data = pushed[0][0].data;
    expect(
      data.type === 'msg' && 'mentionState' in data
        ? data.mentionState
        : undefined,
    ).toBe('me');
    expect(
      data.type === 'msg' && 'textSegments' in data
        ? data.textSegments?.[0]?.kind
        : undefined,
    ).toBe('mention');
    // The preview/unread commit lives in the ticker (tickLiveGroupMessage
    // commits before emitting groupLive$); emitting the event directly tests
    // only the adapter's delivery path. Preview behavior is covered by the
    // social-state specs.
  });

  it('delivers live ticker messages with the member sender instead of the Unknown fallback', () => {
    const state = TestBed.inject(PlaygroundSocialState);
    state.initialize();
    const adapter = makeAdapter();
    const source = adapter.createSource(
      createGroupConversation({
        threadId: PLAYGROUND_TEAM_THREAD_ID,
        account: '!playground',
        publisherNamespaceId: 0,
        profileRev: 1,
      }),
      0,
    ) as MockItemSource;
    const pushed: CbItem<ChatItemData>[][] = [];
    vi.spyOn(source, 'pushLive').mockImplementation((items) =>
      pushed.push(items),
    );

    // Alice (roster[1]): a namespace-0 member with profileRev 1.
    const sender = state.rosters.get(PLAYGROUND_TEAM_THREAD_ID)![1];
    state.groupLive$.next({
      threadId: PLAYGROUND_TEAM_THREAD_ID,
      seq: 101,
      sender,
      contentType: 'PURE_TEXT',
      content: stringifyTextMessageContent({ text: 'ticker body' }),
      createdAtMs: Date.now(),
    });

    expect(pushed).toHaveLength(1);
    const data = pushed[0][0].data;
    expect(data.type).toBe('msg');
    if (data.type !== 'msg') return;
    // The raw push carries the roster member's display name and a
    // revision-backed demand sender, so MockItemSource.shape passes both
    // through instead of falling back to the synthetic "Unknown" snapshot.
    expect(data.name).toBe('Alice');
    expect(data.sender?.kind).toBe('demand');
    if (data.sender?.kind === 'demand') {
      expect(data.sender.account).toBe('alice');
      expect(data.sender.fallbackName).toBe('Alice');
      expect(data.sender.profile.account).toBe('alice');
      expect(data.sender.profile.profileNamespaceId).toBe(0);
      expect(data.sender.profile.rev).toBe(sender.profileRev);
    }
  });

  it('confirms a contact card in the message sequence before the mock reply', async () => {
    const adapter = makeAdapter();
    adapter.itemCount.set(10);
    adapter.sourceLatency.set(0);
    adapter.confirmDelay.set(0);
    adapter.pushSignalDelay.set(0);
    adapter.replyDelay.set(0);
    const source = adapter.createSource(
      { threadId: 1 } as ConversationItem,
      0,
    ) as MockItemSource;
    expect(
      (
        await adapter.sendIntent({
          threadId: 1,
          item: {
            type: 'CONTACT_CARD',
            target: { account: 'alice', namespaceId: 0, profileRev: 1 },
          },
          clientMessageId: 'contact-1',
        })
      ).code,
    ).toBe(0);
    await vi.waitFor(async () => {
      const items = await source.getNewer(10, 10);
      expect(items.length).toBe(2);
      const first = items[0].data;
      if (first.type !== 'msg') throw new Error('expected msg');
      expect(JSON.parse(first.text)).toEqual({
        account: 'alice',
        namespaceId: 0,
        profileRev: 1,
      });
      expect(first.contentType).toBe('CONTACT_CARD');
      expect(items[1].data.type === 'msg' && items[1].data.isSelf).toBe(false);
    });
  });

  it('marks group history and generates messages from multiple members', async () => {
    const adapter = makeAdapter();
    adapter.itemCount.set(100);
    adapter.sourceLatency.set(0);
    adapter.groupSenderCount.set(3);
    const source = adapter.createSource(
      { threadId: 2, type: 'GROUP' } as ConversationItem,
      0,
    );

    const messages = await source.loadWindow({ kind: 'latest', count: 100 });
    const incoming = messages
      .map((item) => item.data)
      .filter((data) => data.type === 'msg' && !data.isSelf);

    expect(
      incoming.every((data) => data.type === 'msg' && data.isGroupConversation),
    ).toBe(true);
    expect(
      new Set(incoming.map((data) => (data.type === 'msg' ? data.name : '')))
        .size,
    ).toBeGreaterThan(1);
  });

  it('serves search, moderation and forwarding entirely from memory', async () => {
    const adapter = makeAdapter();
    adapter.itemCount.set(30);
    adapter.sourceLatency.set(0);
    adapter.createSource({ threadId: 1 } as ConversationItem, 0);

    const search = await firstValueFrom(
      adapter.searchMessages({
        threadId: 1,
        keyword: 'virtual scroll',
        take: 50,
      }),
    );
    const report = await firstValueFrom(
      adapter.reportMessage({ threadId: 1, seq: 1 }),
    );
    const blocked = await firstValueFrom(
      adapter.setBlocked({ threadId: 1, blocked: true }),
    );
    const forward = await firstValueFrom(
      adapter.sendForward({
        threadId: 2,
        sourceMessages: [{ threadId: 1, seq: 1 }],
        mode: 'DIRECT',
        clientMessageId: 'forward-1',
      }),
    );

    expect(search.code).toBe(0);
    expect(search.data?.length).toBeGreaterThan(0);
    expect(report.code).toBe(0);
    expect(blocked.code).toBe(0);
    expect(forward.code).toBe(0);
    expect(adapter.forwardTargets().length).toBe(3);
    expect(adapter.syncWithdrawalsAfterMutation()).toBe(false);
  });

  it('routes search and withdrawal to the requested conversation after switching threads', async () => {
    const adapter = makeAdapter();
    adapter.sourceLatency.set(0);
    adapter.itemCount.set(30);
    const first = adapter.createSource(
      { threadId: 1 } as ConversationItem,
      0,
    ) as MockItemSource;
    adapter.itemCount.set(1);
    const second = adapter.createSource(
      { threadId: 2 } as ConversationItem,
      0,
    ) as MockItemSource;

    const search = await firstValueFrom(
      adapter.searchMessages({
        threadId: 1,
        keyword: 'virtual scroll',
        take: 50,
      }),
    );
    expect(search.data?.length).toBeGreaterThan(0);
    expect(second.search('virtual scroll', 50)).toEqual([]);

    await firstValueFrom(adapter.withdrawMessage({ threadId: 1, seq: 1 }));
    expect(
      (await first.loadWindow({ kind: 'latest', count: 50 })).some(
        (item) => item.id === 1,
      ),
    ).toBe(false);
    expect(
      (await second.loadWindow({ kind: 'latest', count: 50 })).map(
        (item) => item.id,
      ),
    ).toEqual([1]);
  });

  it('keeps withdrawal successful when send errors are enabled', async () => {
    const adapter = makeAdapter();
    adapter.itemCount.set(2);
    adapter.sourceLatency.set(0);
    const source = adapter.createSource(
      { threadId: 1 } as ConversationItem,
      0,
    ) as MockItemSource;
    adapter.sendError.set(true);

    const result = await firstValueFrom(
      adapter.withdrawMessage({ threadId: 1, seq: 1 }),
    );
    expect(result.code).toBe(0);
    expect(
      (await source.loadWindow({ kind: 'latest', count: 50 })).map(
        (item) => item.id,
      ),
    ).toEqual([2]);
  });

  it('confirms a delayed link in its original conversation, not the newly opened one', async () => {
    const adapter = makeAdapter();
    adapter.itemCount.set(0);
    adapter.sourceLatency.set(0);
    adapter.confirmDelay.set(10);
    const first = adapter.createSource(
      { threadId: 1 } as ConversationItem,
      0,
    ) as MockItemSource;
    const sending = adapter.sendIntent({
      threadId: 1,
      item: { type: 'LINK', generationId: 'generation-1' },
      clientMessageId: 'link-1',
    });
    const second = adapter.createSource(
      { threadId: 2 } as ConversationItem,
      0,
    ) as MockItemSource;

    expect((await sending).code).toBe(0);
    expect(
      (await first.loadWindow({ kind: 'latest', count: 50 })).map(
        (item) => item.id,
      ),
    ).toEqual([1]);
    expect(await second.loadWindow({ kind: 'latest', count: 50 })).toEqual([]);
  });

  it('returns the exact sent sequence and projects it independently of the head', async () => {
    const state = TestBed.inject(PlaygroundSocialState);
    state.initialize();
    const adapter = makeAdapter();
    adapter.itemCount.set(10);
    adapter.confirmDelay.set(0);
    adapter.opponentPushCount.set(0);
    const thread = state.conversations
      .items()
      .find((item) => item.threadId === 1)!;
    adapter.createSource(thread, 0);
    state.conversations.applyThreadMeta(1, {
      messageEndSeq: 900,
      lastMessageSeq: null,
    });
    const request = {
      threadId: 1,
      clientMessageId: 'exact',
      item: {
        type: 'PURE_TEXT' as const,
        content: stringifyTextMessageContent({ text: 'Exact preview' }),
      },
    };
    const response = await adapter.sendIntent(request);
    expect(response.data?.message).toEqual({
      threadId: 1,
      seq: 11,
      clientMessageId: 'exact',
    });
    const updated = state.conversations
      .items()
      .find((item) => item.threadId === 1)!;
    expect(updated.lastMessageSeq).toBe(11);
    expect(updated.lastMessagePreview).toBe('Exact preview');
    expect(updated.messageEndSeq).toBe(900);
    expect((await adapter.sendIntent(request)).data).toEqual(response.data);
    expect(
      (await adapter.sendIntent({ ...request, clientMessageId: 'next' })).data
        ?.message.seq,
    ).toBe(12);
  });

  it('distinguishes prepared parts, partial publication, and idempotent published retries', async () => {
    const adapter = makeAdapter();
    const stage = {
      threadId: 1,
      clientMessageId: 'gallery',
      contentType: 'GALLERY' as const,
      fileCnt: 3,
    };
    expect((await firstValueFrom(adapter.stageMedia(stage))).data).toEqual({
      status: 'STAGED',
      clientMessageId: 'gallery',
    });
    expect(
      (await firstValueFrom(adapter.sendCompletedUploadBatch('gallery'))).data,
    ).toEqual({ clientMessageId: 'gallery', sent: false, completed: 0 });
    const file = new File(['file'], 'part.txt');
    const identity = {
      clientMessageId: 'gallery',
      partId: 'first',
      position: 0,
      intent: 'FILE' as const,
    };
    const prepared = await firstValueFrom(
      adapter.uploadPart<{ url: string }>(file, identity),
    );
    expect(prepared.data?.status).toBe('PREPARED');
    expect(prepared.data).not.toHaveProperty('message');
    const partial = (
      await firstValueFrom(adapter.sendCompletedUploadBatch('gallery'))
    ).data;
    expect(partial).toEqual({
      clientMessageId: 'gallery',
      sent: true,
      completed: 1,
      message: { threadId: 1, seq: 1, clientMessageId: 'gallery' },
    });
    const retriedStage = (await firstValueFrom(adapter.stageMedia(stage))).data;
    expect(retriedStage).toEqual({
      status: 'PUBLISHED',
      clientMessageId: 'gallery',
      message: { threadId: 1, seq: 1, clientMessageId: 'gallery' },
    });
    const retriedPart = (
      await firstValueFrom(adapter.uploadPart<{ url: string }>(file, identity))
    ).data;
    expect(retriedPart?.status).toBe('PUBLISHED');
    expect(retriedPart?.result).toEqual(prepared.data?.result);
    expect(
      (await firstValueFrom(adapter.sendCompletedUploadBatch('gallery'))).data,
    ).toEqual(partial);
    URL.revokeObjectURL(prepared.data!.result.url);
  });

  it('publishes the last gallery part once and does not acknowledge a failed upload', async () => {
    const adapter = makeAdapter();
    const stage = {
      threadId: 1,
      clientMessageId: 'auto-gallery',
      contentType: 'GALLERY' as const,
      fileCnt: 2,
    };
    await firstValueFrom(adapter.stageMedia(stage));
    const file = new File(['file'], 'part.txt');
    const identity = {
      clientMessageId: stage.clientMessageId,
      partId: 'first',
      position: 0,
      intent: 'FILE' as const,
    };
    adapter.sendError.set(true);
    const failed = await firstValueFrom(adapter.uploadPart(file, identity));
    expect(failed.code).not.toBe(0);
    expect(failed.data).toBeUndefined();
    adapter.sendError.set(false);
    const first = (
      await firstValueFrom(adapter.uploadPart<{ url: string }>(file, identity))
    ).data!;
    expect(first.status).toBe('PREPARED');
    const last = (
      await firstValueFrom(
        adapter.uploadPart<{ url: string }>(file, {
          ...identity,
          partId: 'last',
          position: 1,
        }),
      )
    ).data!;
    expect(last.status).toBe('PUBLISHED');
    if (last.status !== 'PUBLISHED') throw new Error('expected publication');
    expect(last.message).toEqual({
      threadId: 1,
      seq: 1,
      clientMessageId: stage.clientMessageId,
    });
    URL.revokeObjectURL(first.result.url);
    URL.revokeObjectURL(last.result.url);
  });

  it('completes mock uploads without an HTTP transport', async () => {
    const adapter = makeAdapter();
    const file = new File(['image'], 'sample.png', { type: 'image/png' });
    let loaded = 0;

    await firstValueFrom(
      adapter.stageMedia({
        threadId: 1,
        clientMessageId: 'media-1',
        contentType: 'IMAGE',
      }),
    );
    const result = await firstValueFrom(
      adapter.uploadPart<{
        url: string;
      }>(
        file,
        {
          clientMessageId: 'media-1',
          partId: 'part-1',
          position: 0,
          intent: 'IMAGE',
        },
        (value) => (loaded = value),
      ),
    );

    expect(result.code).toBe(0);
    expect(result.data?.status).toBe('PUBLISHED');
    expect(result.data?.result.url).toContain('blob:');
    if (result.data?.status !== 'PUBLISHED')
      throw new Error('expected publication');
    expect(result.data.message).toEqual({
      threadId: 1,
      seq: 1,
      clientMessageId: 'media-1',
    });
    expect(loaded).toBe(file.size);
    URL.revokeObjectURL(result.data.result.url);
  });
});
