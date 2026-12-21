import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { Subject, of } from 'rxjs';
import {
  MessageRepository,
  type MessageHistoryIntervalPage,
} from './message-repository.service';
import { ClientStorage } from './client-storage';
import { WebsocketService } from './websocket.service';
import { MsgService } from './message.service';
import { SessionStateService } from './session-state.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import type { Message } from './model';

describe('mounted history intervals', () => {
  let repo: MessageRepository;
  let query: ReturnType<typeof vi.fn>;
  let commit: ReturnType<typeof vi.fn>;
  let stream: ReadableStreamDefaultController<Uint8Array>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let streamSignal: AbortSignal;
  const message = { threadId: 42, seq: 79 } as Message;
  const notify = async (left = 20, right = 80, threadId = 42) => {
    stream.enqueue(
      new TextEncoder().encode(
        `event: MESSAGE_HISTORY_INTERVAL\ndata: ${JSON.stringify({ threadId, left, right })}\n\n`,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  // One macrotask lets a synchronously answered page reach commit or rejection.
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const response = () => ({
    code: 0,
    data: {
      items: [
        { kind: 'gap', left: 70, right: 78, recoverable: true },
        { kind: 'message', message },
      ],
      scannedThrough: 71,
      hasMore: true,
    },
  });
  const reply = (data: unknown) => of({ code: 0, data });
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    fetchSpy = vi.fn(async (_url, options) => {
      streamSignal = options.signal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
          },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchSpy);
    query = vi.fn().mockReturnValue(of(response()));
    commit = vi.fn().mockImplementation(async (page) => ({
      messages: page.messages,
      ranges: page.gaps,
    }));
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        MessageRepository,
        {
          provide: ClientStorage,
          useValue: {
            captureMessageLifetime: () => new AbortController().signal,
            messageDbCommitted$: new Subject(),
            tombstoneCommitted$: new Subject(),
            commitBrowserMessagePage: commit,
          },
        },
        { provide: WebsocketService, useValue: { reconnect$: new Subject() } },
        { provide: MsgService, useValue: { queryMessageHistoryPage: query } },
        {
          provide: SessionStateService,
          useValue: { account: signal({ userId: 1 }) },
        },
      ],
    });
    repo = TestBed.inject(MessageRepository);
  });

  it('subscribes immediately, bypasses cached pending ranges and emits only the actual committed scan', async () => {
    const pages: MessageHistoryIntervalPage[] = [];
    const watch = repo
      .watchHistoryInterval(42, 20, 80)
      .subscribe((page) => pages.push(page));
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(fetchSpy.mock.calls[0][0]).toContain(
      '/message/history-interval?threadId=42&left=20&right=80',
    );
    expect(query).not.toHaveBeenCalled();
    await notify();
    await vi.waitFor(() => expect(pages).toHaveLength(1));
    expect(query).toHaveBeenCalledExactlyOnceWith({
      threadId: 42,
      before: 81,
      through: 21,
      take: 50,
    });
    expect(pages[0]).toEqual({
      left: 70,
      right: 80,
      items: [
        { kind: 'serverGap', left: 70, right: 78, state: 'SERVER_PENDING' },
        { kind: 'message', message },
      ],
    });
    expect(commit.mock.calls[0][0].scan).toEqual({ left: 70, right: 80 });
    watch.unsubscribe();
    expect(streamSignal.aborted).toBe(true);
  });

  it('coalesces in-flight notifications into one follow-up query and clips to subscription', async () => {
    const delayed = new Subject<ReturnType<typeof response>>();
    query.mockReturnValueOnce(delayed);
    const pages: MessageHistoryIntervalPage[] = [];
    const watch = repo
      .watchHistoryInterval(42, 20, 80)
      .subscribe((page) => pages.push(page));
    await notify(0, 100);
    await notify(20, 80);
    await notify(20, 80);
    await notify(20, 80, 99);
    expect(query).toHaveBeenCalledTimes(1);
    delayed.next(response());
    await vi.waitFor(() => expect(pages).toHaveLength(2));
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toEqual({
      threadId: 42,
      before: 81,
      through: 21,
      take: 50,
    });
    watch.unsubscribe();
  });

  it('unmount cancels the outstanding page before it can commit', async () => {
    const delayed = new Subject<ReturnType<typeof response>>();
    query.mockReturnValue(delayed);
    const emit = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(emit);
    await notify();
    watch.unsubscribe();
    delayed.next(response());
    await Promise.resolve();
    expect(commit).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('session replacement cancels both stream and late page work', async () => {
    const delayed = new Subject<ReturnType<typeof response>>();
    query.mockReturnValue(delayed);
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe();
    await notify();
    TestBed.inject(SessionLifecycleService).invalidateSession();
    delayed.next(response());
    await Promise.resolve();
    expect(watch.closed).toBe(true);
    expect(streamSignal.aborted).toBe(true);
    expect(commit).not.toHaveBeenCalled();
  });

  it('emits empty deletion exhaustion with its committed scan coordinates', async () => {
    query.mockReturnValue(
      reply({ items: [], scannedThrough: 21, hasMore: false }),
    );
    const next = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(next);
    await notify();
    await vi.waitFor(() =>
      expect(next).toHaveBeenCalledExactlyOnceWith({
        left: 20,
        right: 80,
        items: [],
      }),
    );
    expect(commit).toHaveBeenCalledOnce();
    watch.unsubscribe();
  });

  it('covers the whole notified interval when the server completes before its end', async () => {
    // Requested (20,80], scanned to 50, no more pages: (20,50) is empty, not a gap.
    query.mockReturnValue(reply({ items: [], scannedThrough: 50, hasMore: false }));
    const next = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(next);
    try {
      await notify();
      await vi.waitFor(() =>
        expect(next).toHaveBeenCalledExactlyOnceWith({
          left: 20,
          right: 80,
          items: [],
        }),
      );
      expect(commit.mock.calls[0][0].scan).toEqual({ left: 20, right: 80 });
    } finally {
      watch.unsubscribe();
    }
  });

  it('ends an unauthorized mount instead of retrying it', async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 403 }));
    const error = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe({ error });
    await vi.waitFor(() => expect(watch.closed).toBe(true));
    expect(error).toHaveBeenCalledOnce();
    expect(query).not.toHaveBeenCalled();
  });

  it('commits and publishes the gap item bounded by the actual scan', async () => {
    query.mockReturnValue(
      reply({
        items: [{ kind: 'gap', left: 70, right: 80, recoverable: false }],
        scannedThrough: 71,
        hasMore: true,
      }),
    );
    const next = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(next);
    try {
      await notify();
      await vi.waitFor(() =>
        expect(next).toHaveBeenCalledExactlyOnceWith({
          left: 70,
          right: 80,
          items: [
            {
              kind: 'serverGap',
              left: 70,
              right: 80,
              state: 'SERVER_UNAVAILABLE',
            },
          ],
        }),
      );
      expect(commit.mock.calls[0][0].gaps).toEqual([
        { left: 70, right: 80, state: 'SERVER_UNAVAILABLE' },
      ]);
      expect(query).toHaveBeenCalledOnce();
    } finally {
      watch.unsubscribe();
    }
  });

  it.each([
    { kind: 'gap', left: -1, right: 75, recoverable: true },
    { kind: 'gap', left: 75, right: 75, recoverable: true },
    { kind: 'gap', left: 0, right: 70, recoverable: true },
    { kind: 'gap', left: 80, right: 100, recoverable: true },
    { kind: 'gap', left: 70, right: Number.MAX_SAFE_INTEGER + 1, recoverable: true },
    { kind: 'gap', left: 70, right: 80, recoverable: 'true' },
  ])('rejects a malformed gap item: %j', async (gap) => {
    // The page scanned (70,80]; none of these items is a valid fact about it.
    query.mockReturnValue(reply({ items: [gap], scannedThrough: 71, hasMore: false }));
    const next = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(next);
    try {
      await notify();
      await settle();
      expect(query).toHaveBeenCalledOnce();
      expect(commit).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    } finally {
      watch.unsubscribe();
    }
  });

  it('rejects a gap inside the request but beyond the coordinates the server scanned', async () => {
    // Requested (20,80]; the server stopped its scan at 50, so it states nothing about (40,60].
    query.mockReturnValue(
      reply({
        items: [{ kind: 'gap', left: 40, right: 60, recoverable: true }],
        scannedThrough: 50,
        hasMore: false,
      }),
    );
    const next = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(next);
    try {
      await notify();
      await settle();
      expect(query).toHaveBeenCalledOnce();
      expect(commit).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    } finally {
      watch.unsubscribe();
    }
  });

  it('rejects a message beyond the reported scan before the cache reducer', async () => {
    // The server stopped its scan at 50; completion only makes (20,49] empty,
    // so a body there contradicts the response and is rejected before caching.
    query.mockReturnValue(
      reply({
        items: [{ kind: 'message', message: { threadId: 42, seq: 30 } as Message }],
        scannedThrough: 50,
        hasMore: false,
      }),
    );
    const emit = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(emit);
    try {
      await notify();
      await settle();
      expect(query).toHaveBeenCalledOnce();
      expect(commit).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    } finally {
      watch.unsubscribe();
    }
  });

  it('rejects responses outside the notified scan before the cache reducer', async () => {
    query.mockReturnValue(reply({ items: [], scannedThrough: 1, hasMore: false }));
    const emit = vi.fn();
    const watch = repo.watchHistoryInterval(42, 20, 80).subscribe(emit);
    await notify();
    await settle();
    expect(query).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    watch.unsubscribe();
  });
});
