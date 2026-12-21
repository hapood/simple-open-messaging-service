import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SendingTaskPresentation } from './sending-task-presentation.service';
import { ThreadSendOutbox } from './thread-send-outbox.service';
import { ThreadRepository } from './thread-store.service';
import { WebsocketService, type ConnectionState } from './websocket.service';
import { ClientStorage } from './client-storage';
import type { MessagePublicationReceipt } from '../../../../shared/message-publication';

describe('SendingTaskPresentation execution counts', () => {
  it('scopes active and failed intents and keeps connection graphics independent', async () => {
    let outbox!: ThreadSendOutbox;
    const state = signal<ConnectionState>('open');
    TestBed.configureTestingModule({
      providers: [
        { provide: WebsocketService, useValue: { state } },
        { provide: ThreadRepository, useValue: { items: signal([]) } },
        {
          provide: ClientStorage,
          useValue: {
            enqueuePendingSend: vi.fn().mockResolvedValue(undefined),
            pendingSend: vi.fn(
              async (id: string) => outbox.get(id)?.task ?? null,
            ),
            pendingSends: vi.fn(async () =>
              outbox.tasks().map((row) => row.task),
            ),
            removePendingSend: vi.fn().mockResolvedValue(undefined),
            clearPendingSends: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    });
    outbox = TestBed.inject(ThreadSendOutbox);
    const presentation = TestBed.inject(SendingTaskPresentation);
    for (const [clientMessageId, threadId] of [
      ['text', 1],
      ['failed', 1],
      ['other', 2],
    ] as const) {
      await outbox.enqueue({
        clientMessageId,
        threadId,
        item: { type: 'PURE_TEXT', content: 'hello' },
      });
    }
    await outbox.enqueue({
      clientMessageId: 'upload',
      threadId: 1,
      item: {
        type: 'FILE',
        file: {
          partId: 'part',
          path: 'runtime-file',
          size: 4,
          name: 'file',
          mimeType: 'application/octet-stream',
        },
      },
    });
    outbox.setPhase('failed', 'failed');
    expect(presentation.forThread(1).messageCount).toBe(1);
    expect(presentation.forThread(1).messages).toHaveLength(2);
    expect(presentation.forThread(1).uploadCount).toBe(1);
    expect(presentation.forThread(1).failedCount).toBe(1);
    expect(presentation.forThread(2).messageCount).toBe(1);
    const before = outbox.tasks();
    for (const connection of [
      'reconnecting',
      'disconnected',
      'open',
    ] as const) {
      state.set(connection);
      expect(presentation.forThread(1).unavailable).toBe(connection !== 'open');
      expect(presentation.forThread(1).messageCount).toBe(1);
      expect(outbox.tasks()).toBe(before);
    }
    outbox.setPhase('text', 'failed');
    outbox.setPhase('upload', 'failed');
    expect(presentation.forThread(1).messageCount).toBe(0);
    expect(presentation.forThread(1).uploadCount).toBe(0);
    expect(presentation.forThread(1).failedCount).toBe(3);
    outbox.setPhase('upload', 'failed');
    expect(presentation.forThread(1).failedCount).toBe(3);
    await outbox.remove('text');
    expect(presentation.forThread(1).failedCount).toBe(2);
    await outbox.clear();
    expect(presentation.forThread(1).messages).toEqual([]);
    expect(presentation.forThread(1).uploads).toEqual([]);
    expect(presentation.forThread(2).messageCount).toBe(0);
  });
});

describe('sending presentation publication convergence', () => {
  const receipt: MessagePublicationReceipt = {
    threadId: 7,
    seq: 12,
    clientMessageId: 'sent',
  };
  let published: ReturnType<typeof signal<MessagePublicationReceipt[]>>;
  let items: ReturnType<
    typeof signal<
      Array<{ threadId: number; lastMessageSeq: number; messageEndSeq: number }>
    >
  >;
  let acknowledge: ReturnType<typeof vi.fn>;
  let presentation: SendingTaskPresentation;

  beforeEach(() => {
    published = signal([receipt]);
    items = signal([{ threadId: 7, lastMessageSeq: 11, messageEndSeq: 12 }]);
    acknowledge = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ThreadSendOutbox,
          useValue: {
            tasks: signal([]),
            published,
            publishedSequences: signal(new Map([[7, 12]])),
            acknowledgePreview: acknowledge,
          },
        },
        { provide: ThreadRepository, useValue: { items } },
        { provide: WebsocketService, useValue: { state: signal('open') } },
      ],
    });
    presentation = TestBed.inject(SendingTaskPresentation);
  });

  it('keeps sending visible when the head has advanced but the preview has not', () => {
    expect(presentation.forThread(7).messageCount).toBe(1);
    TestBed.tick();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('ends waiting atomically with a caught-up preview and acknowledges the receipt', () => {
    items.set([{ threadId: 7, lastMessageSeq: 12, messageEndSeq: 15 }]);
    expect(presentation.forThread(7).messageCount).toBe(0);
    TestBed.tick();
    expect(acknowledge).toHaveBeenCalledWith(7, 12);
  });

  it('accepts a newer preview and isolates other threads', () => {
    items.set([{ threadId: 7, lastMessageSeq: 15, messageEndSeq: 15 }]);
    expect(presentation.forThread(7).messageCount).toBe(0);
    expect(presentation.forThread(8).messageCount).toBe(0);
  });

  it('retains a later publication when an earlier one is covered', () => {
    published.set([receipt, { ...receipt, seq: 14, clientMessageId: 'later' }]);
    items.set([{ threadId: 7, lastMessageSeq: 12, messageEndSeq: 14 }]);
    expect(presentation.forThread(7).messageCount).toBe(1);
  });
});
