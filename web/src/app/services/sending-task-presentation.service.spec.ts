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
  let heads: ReturnType<typeof signal<Map<number, number>>>;
  let presentation: SendingTaskPresentation;

  beforeEach(() => {
    published = signal([receipt]);
    heads = signal(new Map([[7, 12]]));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ThreadSendOutbox,
          useValue: {
            tasks: signal([]),
            published,
            publishedSequences: heads,
          },
        },
        { provide: WebsocketService, useValue: { state: signal('open') } },
      ],
    });
    presentation = TestBed.inject(SendingTaskPresentation);
  });

  it('does not count published messages as executing sends', () => {
    expect(presentation.forThread(7)).toMatchObject({
      publications: [receipt], publishedSeq: 12, messageCount: 0, failedCount: 0,
    });
  });

  it('keeps the publication head after receipt cleanup', () => {
    const facts = presentation.selectThread(7);
    expect(facts().publications).toEqual([receipt]);
    published.set([]);
    expect(facts()).toMatchObject({ publications: [], publishedSeq: 12 });
  });

  it('isolates receipts and publication heads by thread', () => {
    expect(presentation.forThread(8)).toMatchObject({ publications: [], publishedSeq: 0 });
  });

  it('reports later publications independently of earlier cleanup', () => {
    const later = { ...receipt, seq: 14, clientMessageId: 'later' };
    published.set([receipt, later]);
    heads.set(new Map([[7, 14]]));
    expect(presentation.forThread(7).publications).toEqual([receipt, later]);
    published.set([later]);
    expect(presentation.forThread(7)).toMatchObject({ publications: [later], publishedSeq: 14 });
  });
});
