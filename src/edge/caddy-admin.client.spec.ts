import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CaddyAdminClient } from './caddy-admin.client.js';

describe('CaddyAdminClient', () => {
  let dir: string;
  let socketPath: string;
  let server: http.Server;
  let lastRequest: { method?: string; url?: string; contentType?: string; body: string } | null;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'soms-caddy-admin-'));
    socketPath = join(dir, 'caddy-admin.sock');
    lastRequest = null;

    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        lastRequest = {
          method: req.method,
          url: req.url,
          contentType: req.headers['content-type'],
          body,
        };
        if (req.url === '/config/') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ apps: {} }));
          return;
        }
        if (req.url === '/adapt') {
          if (body.includes('INVALID')) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid caddyfile syntax' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ apps: { http: {} } }));
          return;
        }
        if (req.url === '/load') {
          if (body.includes('FAIL_LOAD')) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'bind failed' }));
            return;
          }
          res.writeHead(200);
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it('detects reachability on Unix socket', async () => {
    const client = new CaddyAdminClient(socketPath);
    expect(await client.isReachable()).toBe(true);

    const unreachable = new CaddyAdminClient(join(dir, 'missing.sock'));
    expect(await unreachable.isReachable()).toBe(false);
  });

  it('adapts valid and invalid Caddyfiles via /adapt', async () => {
    const client = new CaddyAdminClient(socketPath);
    const ok = await client.adaptCaddyfile(':7667 {\n  reverse_proxy 127.0.0.1:3000\n}\n');
    expect(ok).toEqual({ ok: true });
    expect(lastRequest?.contentType).toBe('text/caddyfile');

    const bad = await client.adaptCaddyfile('INVALID');
    expect(bad).toEqual({ ok: false, error: 'invalid caddyfile syntax' });
  });

  it('loads Caddyfile via /load and surfaces errors', async () => {
    const client = new CaddyAdminClient(socketPath);
    await expect(client.loadCaddyfile(':7667 {\n}\n')).resolves.toBeUndefined();
    await expect(client.loadCaddyfile('FAIL_LOAD')).rejects.toThrow('bind failed');
  });
});
