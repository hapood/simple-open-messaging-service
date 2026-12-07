import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startS2sProxy, type S2sProxy } from '../federation-proxy.js';

const waitOptions = { timeout: 2000, interval: 10 };

describe('state-feed proxy barrier', () => {
  let server: http.Server | undefined;
  let proxy: S2sProxy | undefined;
  const clients: http.ClientRequest[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) client.destroy();
    await proxy?.close();
    if (server) {
      const closed = new Promise<void>((resolve) =>
        server!.close(() => resolve()),
      );
      server.closeAllConnections();
      await closed;
    }
  });

  async function boot(handler: http.RequestListener) {
    server = http.createServer(handler);
    await new Promise<void>((resolve) =>
      server!.listen(0, '127.0.0.1', resolve),
    );
    proxy = await startS2sProxy((server.address() as { port: number }).port);
    return proxy;
  }

  function get(path: string) {
    let client!: http.ClientRequest;
    const result = new Promise<{
      status: number;
      body: string;
      marker?: string;
    }>((resolve, reject) => {
      client = http.get(
        {
          hostname: '127.0.0.1',
          port: proxy!.port,
          path,
          headers: { host: 'signed.test', 'x-test': 'preserved' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              body: Buffer.concat(chunks).toString(),
              marker: res.headers['x-marker'] as string | undefined,
            }),
          );
        },
      );
      client.on('error', reject);
      clients.push(client);
    });
    // Cancellation tests intentionally reject; attach a handler before destroying.
    void result.catch(() => {});
    return { client, result };
  }

  it('drains forwarded responses and holds new pulls without blocking other traffic', async () => {
    const feeds: http.ServerResponse[] = [];
    const p = await boot((req, res) => {
      expect(req.headers.host).toBe('signed.test');
      expect(req.headers['x-test']).toBe('preserved');
      if (req.url?.startsWith('/somfp/v1/state-feed')) feeds.push(res);
      else res.end('health');
    });
    const first = get('/somfp/v1/state-feed');
    await vi.waitFor(() => expect(feeds).toHaveLength(1), waitOptions);
    feeds[0].writeHead(200, { 'x-marker': 'original' });
    feeds[0].write('before-');
    p.blockStateFeed(true);
    const second = get('/somfp/v1/state-feed?after=1');
    await vi.waitFor(
      () => expect(p.blockedStateFeedCount()).toBe(1),
      waitOptions,
    );
    expect(p.inFlightStateFeedCount()).toBe(1);
    expect(feeds).toHaveLength(1);
    expect((await get('/somfp/v1/health').result).body).toBe('health');
    feeds[0].end('leave');
    expect(await first.result).toEqual({
      status: 200,
      body: 'before-leave',
      marker: 'original',
    });
    await vi.waitFor(
      () => expect(p.inFlightStateFeedCount()).toBe(0),
      waitOptions,
    );
    p.blockStateFeed(false);
    await vi.waitFor(() => expect(feeds).toHaveLength(2), waitOptions);
    feeds[1].end('after-rejoin');
    expect((await second.result).body).toBe('after-rejoin');
    await vi.waitFor(
      () => expect(p.inFlightStateFeedCount()).toBe(0),
      waitOptions,
    );
  }, 5000);

  it('cancels held and forwarded pulls without replay or leaked tracking', async () => {
    const feeds: http.ServerResponse[] = [];
    const p = await boot((_req, res) => feeds.push(res));
    p.blockStateFeed(true);
    const held = get('/somfp/v1/state-feed');
    await vi.waitFor(
      () => expect(p.blockedStateFeedCount()).toBe(1),
      waitOptions,
    );
    held.client.destroy();
    await vi.waitFor(
      () => expect(p.blockedStateFeedCount()).toBe(0),
      waitOptions,
    );
    p.blockStateFeed(false);
    const active = get('/somfp/v1/state-feed?after=2');
    await vi.waitFor(() => expect(feeds).toHaveLength(1), waitOptions);
    active.client.destroy();
    await vi.waitFor(() => {
      expect(p.inFlightStateFeedCount()).toBe(0);
      expect(feeds[0].destroyed).toBe(true);
    }, waitOptions);
    expect(feeds).toHaveLength(1);
  }, 5000);

  it('clears tracking when the upstream disconnects mid-response', async () => {
    let response: http.ServerResponse | undefined;
    const p = await boot((_req, res) => {
      response = res;
      res.writeHead(200, { 'content-length': '100' });
      res.write('partial');
    });
    const pull = get('/somfp/v1/state-feed');
    await vi.waitFor(() => expect(response).toBeDefined(), waitOptions);
    response!.destroy();
    await expect(pull.result).rejects.toThrow();
    await vi.waitFor(
      () => expect(p.inFlightStateFeedCount()).toBe(0),
      waitOptions,
    );
  }, 5000);

  it('closes held and in-flight exchanges during teardown', async () => {
    const p = await boot(() => {});
    get('/somfp/v1/state-feed');
    await vi.waitFor(
      () => expect(p.inFlightStateFeedCount()).toBe(1),
      waitOptions,
    );
    p.blockStateFeed(true);
    get('/somfp/v1/state-feed?after=1');
    await vi.waitFor(
      () => expect(p.blockedStateFeedCount()).toBe(1),
      waitOptions,
    );
    await p.close();
    expect(p.inFlightStateFeedCount()).toBe(0);
    expect(p.blockedStateFeedCount()).toBe(0);
    proxy = undefined;
  }, 5000);
});
