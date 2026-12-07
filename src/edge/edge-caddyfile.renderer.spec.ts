import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderEdgeCaddyfile } from './edge-caddyfile.renderer.js';
import {
  createDefaultEdgeConfig,
  type EdgeConfig,
} from './edge-config.types.js';

const identity = 'identity.example.test';
const web = 'chat.example.test';
const lan = 'lan.example.test';
const binary = process.env.CADDY_BIN || 'caddy';
const version = spawnSync(binary, ['version'], { encoding: 'utf8' });
const versionParts = version.stdout?.match(/v?(\d+)\.(\d+)/);
// Older system packages cannot parse the renderer's persist_config option.
const available =
  version.status === 0 &&
  Boolean(versionParts) &&
  (Number(versionParts![1]) > 2 ||
    (Number(versionParts![1]) === 2 && Number(versionParts![2]) >= 10));
if ((process.env.CI || process.env.CADDY_BIN) && !available) {
  throw new Error(`Caddy routing tests require Caddy 2.10 or newer: ${binary}`);
}

function config(overrides: Partial<EdgeConfig> = {}): EdgeConfig {
  return {
    ...createDefaultEdgeConfig(),
    mode: 'single-port',
    webDomain: web,
    lanDomain: lan,
    ...overrides,
  };
}

function render(
  overrides: Partial<EdgeConfig> = {},
  domain: string | null = identity,
) {
  return renderEdgeCaddyfile({
    config: config(overrides),
    identityDomain: domain,
    dnsCredentials: null,
    adminSocketPath: '/tmp/soms/caddy-admin.sock',
    backendUpstream: '127.0.0.1:3000',
  });
}

describe('edge Caddyfile renderer', () => {
  it.each(['bootstrap', 'standard', 'single-port', 'behind-proxy'] as const)(
    'keeps Caddy storage on the app data mount and config persistence off in %s mode',
    (mode) => {
      const globalOptions = render({ mode }).split('\n\n')[0];
      expect(globalOptions).toContain(
        '  storage file_system {\n    root /app/data/caddy\n  }',
      );
      expect(globalOptions).toContain('  persist_config off\n');
    },
  );

  it.each(['standard', 'single-port'] as const)(
    'includes identity SNI and distinct application names in %s mode',
    (mode) => {
      const port = mode === 'standard' ? 443 : 7667;
      const output = render({ mode, httpsPort: port });
      expect(output).toContain(
        `https://${identity}:${port}, https://${web}:${port}, https://${lan}:${port} {`,
      );
      expect(output).toContain('persist_config off');
      expect(output).toContain(`host ${identity}`);
      expect(output).toContain('not path /somfp /somfp/*');
    },
  );

  it.each([
    null,
    { provider: 'cloudflare' as const, values: {} as Record<string, string> },
    { provider: 'cloudflare' as const, values: { apiToken: ' ' } },
    {
      provider: 'duckdns' as const,
      values: { apiToken: 'wrong-provider-token' },
    },
  ])(
    'rejects unresolved DNS credentials for DNS challenge mode (%j)',
    (dnsCredentials) => {
      expect(() =>
        renderEdgeCaddyfile({
          config: config({
            tls: {
              mode: 'acme-dns',
              acmeEmail: null,
              dnsProvider: 'cloudflare',
            },
          }),
          identityDomain: identity,
          dnsCredentials,
          adminSocketPath: '/tmp/soms/caddy-admin.sock',
          backendUpstream: '127.0.0.1:3000',
        }),
      ).toThrow("Missing required DNS credential 'apiToken' for cloudflare");
    },
  );

  it('deduplicates equal identity and web names without separating their routes', () => {
    const output = render({ webDomain: identity, lanDomain: identity });
    expect(output).toContain(`https://${identity}:7667 {`);
    expect(output).not.toContain('@identity_application');
    expect(output).not.toContain('@application_federation');
  });

  it('allows a web-only edge before an identity is bound', () => {
    expect(render({}, null)).toContain(`https://${web}:7667`);
    expect(() => render({ webDomain: null }, null)).toThrow(
      'without a webDomain or identityDomain',
    );
  });

  it('restricts actual admin API and page paths by IPv4 and IPv6 peer addresses', () => {
    const output = render({ adminLanOnly: true, lanDomain: null });
    expect(output).toContain('/api/v1/admin /api/v1/admin/*');
    expect(output).toContain(
      'not remote_ip 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.1 ::1 fc00::/7 fe80::/10',
    );
    expect(output.indexOf('respond @admin_denied 403')).toBeLessThan(
      output.indexOf('redir /admin'),
    );
    expect(output).not.toContain('client_ip');
    expect(output).not.toContain('X-Forwarded-For');
  });

  it('fails closed for LAN-only admin behind a proxy without a trusted client-IP contract', () => {
    const output = render({ mode: 'behind-proxy', adminLanOnly: true });
    expect(output).toContain('respond @admin_denied 403');
    expect(output).not.toContain('remote_ip');
    expect(output).not.toContain('trusted_proxies');
  });

  it('keeps bootstrap HTTPS-only and independent of configured hostnames', () => {
    const output = render({
      mode: 'bootstrap',
      bootstrapPort: 8765,
      bootstrapAccess: 'loopback',
    });
    expect(output).toContain('https://:8765 {');
    expect(output).toContain('bind 127.0.0.1 ::1');
    expect(output).toContain('auto_https disable_redirects');
    expect(output).toContain(
      'tls /app/data/bootstrap-tls/cert.pem /app/data/bootstrap-tls/key.pem',
    );
    expect(output).not.toContain('http://');
    expect(output).not.toContain('@unknown_host');
  });
});

describe.skipIf(!available)('generated routes in Caddy', () => {
  it.each(['bootstrap', 'standard', 'single-port', 'behind-proxy'] as const)(
    'adapts %s with the shared storage root and no config autosave',
    async (mode) => {
      const directory = await mkdtemp(join(tmpdir(), 'soms-edge-adapt-'));
      try {
        const file = join(directory, 'Caddyfile');
        const port = mode === 'standard' ? 443 : 7667;
        await writeFile(file, render({ mode, httpsPort: port }));
        // Adapt only: no provisioning, certificate issuance, or bound listeners.
        const result = spawnSync(
          binary,
          ['adapt', '--config', file, '--adapter', 'caddyfile'],
          {
            encoding: 'utf8',
          },
        );
        expect(result.status, result.stderr).toBe(0);
        const adapted = JSON.parse(result.stdout);
        expect(adapted.storage).toEqual({
          module: 'file_system',
          root: '/app/data/caddy',
        });
        expect(adapted.admin.config.persist).toBe(false);
        const servers = Object.values(adapted.apps.http.servers) as {
          listen: string[];
          automatic_https?: { disable_redirects?: boolean; disable?: boolean };
        }[];
        expect(servers).toHaveLength(1);
        expect(servers[0].listen).toEqual([`:${port}`]);
        if (mode === 'bootstrap' || mode === 'single-port') {
          expect(servers[0].automatic_https?.disable_redirects).toBe(true);
        } else if (mode === 'behind-proxy') {
          expect(servers[0].automatic_https?.disable).toBe(true);
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { mode: 'single-port', deny: false },
    { mode: 'single-port', deny: true },
    { mode: 'behind-proxy', deny: false },
    { mode: 'behind-proxy', deny: true },
  ] as const)(
    'enforces routing and admin denial ($mode, deny=$deny)',
    async ({ mode, deny }) => {
      const directory = await mkdtemp(join(tmpdir(), 'soms-edge-routing-'));
      const seen: string[] = [];
      const backend = createServer((req, res) => {
        seen.push(req.url!);
        res.end('backend');
      });
      let child: ChildProcess | undefined;
      try {
        backend.listen(0, '127.0.0.1');
        await once(backend, 'listening');
        const reserve = createServer();
        reserve.listen(0, '127.0.0.1');
        await once(reserve, 'listening');
        const port = (reserve.address() as AddressInfo).port;
        await new Promise<void>((resolve) => reserve.close(() => resolve()));
        await writeFile(join(directory, 'index.html'), 'test SPA');
        let output = renderEdgeCaddyfile({
          config: config({
            mode,
            httpsPort: port,
            tls: { mode: 'internal', acmeEmail: null, dnsProvider: null },
            adminLanOnly: mode === 'single-port' || deny,
          }),
          identityDomain: identity,
          dnsCredentials: null,
          adminSocketPath: join(directory, 'admin.sock'),
          backendUpstream: `127.0.0.1:${(backend.address() as AddressInfo).port}`,
        });
        // Use real loopback peers outside the allowlist to test the public-source
        // rejection branch without requiring public interfaces or root privileges.
        if (mode === 'single-port' && deny)
          output = output.replace('127.0.0.1 ::1', '192.0.2.1 2001:db8::1');
        // Explicit storage bypasses XDG_DATA_HOME; relocate app data as well as
        // static assets so running Caddy never writes to the host's /app tree.
        output = output
          .replace('{\n', '{\n  skip_install_trust\n')
          .replace(`:${port} {\n`, `:${port} {\n  bind 127.0.0.1 ::1\n`)
          .replaceAll('/app/data', join(directory, 'data'))
          .replaceAll('/app/public/admin', directory)
          .replaceAll('/app/public/web', directory);
        expect(output).not.toContain('/app/');
        const file = join(directory, 'Caddyfile');
        await writeFile(file, output);
        child = spawn(
          binary,
          ['run', '--config', file, '--adapter', 'caddyfile'],
          {
            stdio: ['ignore', 'ignore', 'pipe'],
            env: {
              ...process.env,
              XDG_CONFIG_HOME: directory,
              XDG_DATA_HOME: directory,
            },
          },
        );
        let logs = '';
        child.stderr!.on('data', (chunk) => {
          logs += chunk;
        });
        const get = (host: string, path: string, peer = '127.0.0.1') =>
          new Promise<{ status: number; body: string; san?: string }>(
            (resolve, reject) => {
              const request =
                mode === 'single-port' ? httpsRequest : httpRequest;
              const req = request(
                {
                  hostname: peer,
                  port,
                  path,
                  servername: host,
                  rejectUnauthorized: false,
                  headers: {
                    Host: host,
                    'X-Forwarded-For': '192.168.1.1',
                    'X-Real-IP': '::1',
                    Forwarded: 'for=192.168.1.1',
                  },
                  signal: AbortSignal.timeout(2000),
                  agent: false,
                },
                (res) => {
                  let body = '';
                  res.on('data', (chunk) => {
                    body += chunk;
                  });
                  const socket = res.socket as typeof res.socket & {
                    getPeerCertificate?: () => { subjectaltname?: string };
                  };
                  const san = socket.getPeerCertificate?.().subjectaltname;
                  res.on('end', () =>
                    resolve({ status: res.statusCode!, body, san }),
                  );
                },
              );
              req.on('error', reject);
              req.end();
            },
          );
        let ready = false;
        for (let i = 0; i < 100; i++) {
          try {
            await get(web, '/');
            ready = true;
            break;
          } catch {
            if (child.exitCode !== null) break;
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        }
        expect(ready, logs).toBe(true);
        if (mode === 'single-port') {
          await expect(
            access(
              join(directory, 'data/caddy/pki/authorities/local/root.key'),
            ),
          ).resolves.toBeUndefined();
          await expect(
            access(join(directory, 'caddy/pki')),
          ).rejects.toMatchObject({ code: 'ENOENT' });
        }
        await expect(
          access(join(directory, 'caddy', 'autosave.json')),
        ).rejects.toMatchObject({ code: 'ENOENT' });
        for (const path of ['/somfp', '/somfp/discovery', '/somfp/v1/health']) {
          const response = await get(identity, path);
          expect(response.body).toBe('backend');
          if (mode === 'single-port')
            expect(response.san).toContain(`DNS:${identity}`);
          for (const host of [web, lan]) {
            const before = seen.length;
            expect((await get(host, path)).status).toBe(404);
            expect(seen).toHaveLength(before);
          }
        }
        for (const path of [
          '/',
          '/index.html',
          '/client-route',
          '/admin',
          '/admin/',
          '/api/v1/config',
          '/api/v1/admin/test',
          '/uploads/test',
        ]) {
          const before = seen.length;
          expect((await get(identity, path)).status).toBe(404);
          expect(seen).toHaveLength(before);
        }
        for (const host of [web, lan]) {
          expect((await get(host, '/client-route')).body).toBe('test SPA');
          expect((await get(host, '/api/v1/config')).body).toBe('backend');
          for (const peer of ['127.0.0.1', '::1']) {
            for (const path of [
              '/admin',
              '/admin/',
              '/admin/settings',
              '/api/v1/admin',
              '/api/v1/admin/test',
              '/api/admin/test',
            ]) {
              const before = seen.length;
              const response = await get(host, path, peer);
              expect(response.status, `${host} ${peer} ${path}`).toBe(
                deny ? 403 : path === '/admin' ? 308 : 200,
              );
              if (deny) expect(seen).toHaveLength(before);
            }
          }
        }
        if (mode === 'behind-proxy') {
          for (const path of ['/', '/api/v1/config', '/somfp/discovery']) {
            expect((await get('unknown.example.test', path)).status).toBe(404);
          }
        }
      } finally {
        if (child && child.exitCode === null) {
          const exited = once(child, 'exit');
          child.kill('SIGTERM');
          await exited;
        }
        backend.closeAllConnections();
        await new Promise<void>((resolve) => backend.close(() => resolve()));
        await rm(directory, { recursive: true, force: true });
      }
    },
    20000,
  );
});
