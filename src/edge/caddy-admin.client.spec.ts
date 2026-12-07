import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaddyAdminClient } from './caddy-admin.client.js';

describe('CaddyAdminClient Unix socket protocol', () => {
  let root: string;
  let socket: string;
  let server: http.Server;
  let requests: Array<{
    method: string | undefined;
    path: string | undefined;
    type: string | undefined;
    body: string;
  }>;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'caddy-protocol-'));
    socket = join(root, 'admin.sock');
    requests = [];
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString();
        requests.push({
          method: req.method,
          path: req.url,
          type: req.headers['content-type'],
          body,
        });
        if (body === 'ABORT') {
          res.writeHead(200, { 'Content-Length': 100 });
          res.write('partial');
          setImmediate(() => res.destroy());
          return;
        }
        if (body === 'INVALID' || body === 'FAIL_LOAD') {
          res.writeHead(body === 'INVALID' ? 400 : 500);
          res.end(
            JSON.stringify({
              error: body === 'INVALID' ? 'invalid syntax' : 'bind failed',
            }),
          );
          return;
        }
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });
  it('probes the socket and reports missing sockets as unreachable', async () => {
    expect(await new CaddyAdminClient(socket).isReachable()).toBe(true);
    expect(requests[0]).toMatchObject({ method: 'GET', path: '/config/' });
    expect(
      await new CaddyAdminClient(join(root, 'missing')).isReachable(),
    ).toBe(false);
  });
  it('posts full Caddyfiles and distinguishes adapt rejection from transport failure', async () => {
    const client = new CaddyAdminClient(socket);
    const config = ':7667 {\n reverse_proxy localhost:3000\n}';
    expect(await client.adaptCaddyfile(config)).toEqual({ ok: true });
    expect(requests[0]).toEqual({
      method: 'POST',
      path: '/adapt',
      type: 'text/caddyfile',
      body: config,
    });
    expect(await client.adaptCaddyfile('INVALID')).toEqual({
      ok: false,
      error: 'invalid syntax',
    });
    await expect(
      new CaddyAdminClient(join(root, 'missing')).adaptCaddyfile(config),
    ).rejects.toThrow();
  });
  it('loads over the socket and rejects Caddy load errors', async () => {
    const client = new CaddyAdminClient(socket);
    await expect(client.loadCaddyfile('valid')).resolves.toBeUndefined();
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: '/load',
      body: 'valid',
    });
    await expect(client.loadCaddyfile('FAIL_LOAD')).rejects.toThrow(
      'bind failed',
    );
  });
  it('rejects an interrupted response instead of waiting indefinitely', async () => {
    await expect(
      new CaddyAdminClient(socket).loadCaddyfile('ABORT'),
    ).rejects.toThrow();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('waits through initial socket unavailability but stops probing when ready', async () => {
  vi.useFakeTimers();
  const client = new CaddyAdminClient('/unused');
  const reachable = vi
    .spyOn(client, 'isReachable')
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const ready = client.waitUntilReady(500);
  await vi.advanceTimersByTimeAsync(100);
  await ready;
  expect(reachable).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds cold-start waiting and leaves no retry timer on failure', async () => {
  vi.useFakeTimers();
  const client = new CaddyAdminClient('/unused');
  vi.spyOn(client, 'isReachable').mockResolvedValue(false);
  const failure = expect(client.waitUntilReady(200)).rejects.toThrow(
    'readiness deadline',
  );
  await vi.advanceTimersByTimeAsync(200);
  await failure;
  expect(vi.getTimerCount()).toBe(0);
});
