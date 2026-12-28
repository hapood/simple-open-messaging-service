import type { ToMain, ToWorker } from './sse-worker-protocol';

describe('browser SSE worker', () => {
  const listeners = new Map<string, (event: MessageEvent<ToWorker>) => void>();
  const posted: ToMain[] = [];
  const send = (message: ToWorker) =>
    listeners.get('message')!({ data: message } as MessageEvent<ToWorker>);
  const start = () => send({ type: 'start', url: '/api/v1/events' });
  const hello = { userId: 1, stateFeedEndId: 3, threadFeedEndId: 0 };
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const frame = (event: string, data: unknown) =>
    stream.enqueue(
      new TextEncoder().encode(
        `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      ),
    );
  const fetchStream = vi.fn(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
          },
        }),
      ),
  );
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  beforeAll(async () => {
    vi.stubGlobal('self', {
      postMessage: (message: ToMain) => posted.push(message),
      addEventListener: (
        name: string,
        handler: (event: MessageEvent<ToWorker>) => void,
      ) => listeners.set(name, handler),
    });
    await import('./sse.worker');
  });
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.stubGlobal('fetch', fetchStream.mockClear());
    posted.length = 0;
    start();
    await tick();
  });
  afterEach(async () => {
    send({ type: 'stop' });
    await tick();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  afterAll(() => vi.unstubAllGlobals());

  it('requires HELLO within 10s of each open despite heartbeats and backs off on repeated failure', async () => {
    await tick(9_999);
    frame('heartbeat', {});
    await tick();
    expect(posted.at(-1)).toEqual({ type: 'state', state: 'open' });
    await tick(1);
    expect(posted.at(-1)).toEqual({ type: 'reconnect-in', ms: 1000 });
    await tick(1000);
    expect(fetchStream).toHaveBeenCalledTimes(2);
    await tick(10_000);
    expect(posted.at(-1)).toEqual({ type: 'reconnect-in', ms: 2000 });
  });

  it('forwards valid feed frames and cancels the handshake deadline', async () => {
    frame('HELLO', hello);
    frame('STATE_FEED_UPDATED', { feedId: 4 });
    frame('THREAD_FEED_UPDATED', { threadFeedEndId: 2147483647 });
    await tick(10_001);
    expect(
      posted.filter((m) => m.type === 'event').map((m) => m.payload.data),
    ).toEqual([hello, { feedId: 4 }, { threadFeedEndId: 2147483647 }]);
    expect(posted).not.toContainEqual({ type: 'state', state: 'reconnecting' });
  });

  it.each([
    ['HELLO', { ...hello, userId: 0 }],
    ['HELLO', { ...hello, stateFeedEndId: -1 }],
    ['HELLO', { ...hello, threadFeedEndId: '1' }],
    ['HELLO', { userId: 1 }],
    ['STATE_FEED_UPDATED', { feedId: Number.MAX_SAFE_INTEGER + 1 }],
    ['STATE_FEED_UPDATED', { feedId: 1.2 }],
    ['THREAD_FEED_UPDATED', { threadFeedEndId: -1, sseUuid: 'bad' }],
    ['THREAD_FEED_UPDATED', { threadFeedEndId: 2147483648 }],
  ] as const)(
    'rejects invalid %s %j before fan-out or receipt',
    async (event, data) => {
      if (event !== 'HELLO') frame('HELLO', hello);
      frame(event, data);
      await tick();
      expect(
        posted.some((m) => m.type === 'event' && m.payload.event === event),
      ).toBe(false);
      expect(posted.at(-1)).toEqual({ type: 'reconnect-in', ms: 1000 });
      await tick(3100);
      expect(fetchStream).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps one owner across duplicate network notifications, starts and retries', async () => {
    start();
    frame('HELLO', hello);
    await tick();
    send({ type: 'network-offline' });
    listeners.get('offline')!(new MessageEvent('offline'));
    await tick();
    expect(posted.at(-1)).toEqual({ type: 'reconnect-in', ms: 1000 });
    listeners.get('online')!(new MessageEvent('online'));
    send({ type: 'network-online' });
    await tick();
    frame('HELLO', hello);
    await tick(1100);
    expect(fetchStream).toHaveBeenCalledTimes(2);
    expect(posted.filter((m) => m.type === 'reconnect')).toHaveLength(1);
    stream.close();
    await tick();
    send({ type: 'retry-now' });
    await tick();
    expect(fetchStream).toHaveBeenCalledTimes(3);
    send({ type: 'stop' });
    await tick(12_000);
    expect(fetchStream).toHaveBeenCalledTimes(3);
    expect(
      posted.filter((m) => m.type === 'state' && m.state === 'closed'),
    ).toHaveLength(1);
  });
});
