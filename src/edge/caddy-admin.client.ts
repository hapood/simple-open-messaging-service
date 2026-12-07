import http from 'node:http';
import { Injectable } from '@nestjs/common';

export const DEFAULT_CADDY_ADMIN_SOCKET = '/tmp/soms/caddy-admin.sock';

export type CaddyAdaptResult = { ok: true } | { ok: false; error: string };

@Injectable()
export class CaddyAdminClient {
  constructor(private readonly socketPath: string) {}

  getSocketPath(): string {
    return this.socketPath;
  }

  async isReachable(timeoutMs = 1500): Promise<boolean> {
    try {
      const res = await this.request(
        'GET',
        '/config/',
        undefined,
        undefined,
        timeoutMs,
      );
      return res.statusCode >= 200 && res.statusCode < 300;
    } catch {
      return false;
    }
  }

  async waitUntilReady(timeoutMs = 10_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (
        await this.isReachable(
          Math.max(1, Math.min(500, deadline - performance.now())),
        )
      )
        return;
      const remaining = deadline - performance.now();
      if (remaining > 0)
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(100, remaining)),
        );
    }
    throw new Error('Caddy readiness deadline exceeded');
  }

  async adaptCaddyfile(caddyfile: string): Promise<CaddyAdaptResult> {
    const res = await this.request(
      'POST',
      '/adapt',
      'text/caddyfile',
      caddyfile,
    );
    if (res.statusCode >= 200 && res.statusCode < 300) {
      return { ok: true };
    }
    return {
      ok: false,
      error:
        extractCaddyError(res.body) ||
        `Caddy /adapt failed (${res.statusCode})`,
    };
  }

  async loadCaddyfile(caddyfile: string): Promise<void> {
    const res = await this.request(
      'POST',
      '/load',
      'text/caddyfile',
      caddyfile,
    );
    if (res.statusCode < 200 || res.statusCode >= 300) {
      const detail =
        extractCaddyError(res.body) || `Caddy /load failed (${res.statusCode})`;
      throw new Error(detail);
    }
  }

  private request(
    method: 'GET' | 'POST',
    path: string,
    contentType?: string,
    body?: string,
    timeoutMs = 10_000,
  ): Promise<{ statusCode: number; body: string }> {
    return new Promise((resolve, reject) => {
      const payload =
        body !== undefined ? Buffer.from(body, 'utf8') : undefined;
      const headers: http.OutgoingHttpHeaders = {};
      if (contentType) headers['Content-Type'] = contentType;
      if (payload) headers['Content-Length'] = payload.length;

      const req = http.request(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          res.on('error', reject);
          res.on('aborted', () =>
            reject(new Error('Caddy admin response interrupted')),
          );
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(
          new Error(`Caddy admin request timed out: ${method} ${path}`),
        );
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }
}

function extractCaddyError(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { error?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim();
    }
  } catch {
    // Plain text error body
  }
  return trimmed;
}
