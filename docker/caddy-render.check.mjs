#!/usr/bin/env node
// Validates the compiled database-driven edge renderer against the image's Caddy binary.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const caddy = process.argv[2] || 'caddy';
const root = process.argv[3] || '/app';
const { renderEdgeCaddyfile } = await import(
  pathToFileURL(join(root, 'dist/src/edge/edge-caddyfile.renderer.js')).href
);
const directory = mkdtempSync(join(tmpdir(), 'soms-edge-'));
const base = {
  webDomain: null,
  lanDomain: null,
  httpsPort: 7667,
  tls: { mode: 'internal', acmeEmail: null, dnsProvider: null },
  clientCerts: false,
  adminLanOnly: false,
  bootstrapPort: 7667,
  bootstrapAccess: 'all',
  updatedAt: Date.UTC(2026, 0, 1),
};
const scenarios = [
  ['bootstrap', { ...base, mode: 'bootstrap' }, null],
  [
    'public https',
    {
      ...base,
      mode: 'standard',
      webDomain: 'chat.example.com',
      httpsPort: 443,
      tls: {
        mode: 'acme-http',
        acmeEmail: 'ops@example.com',
        dnsProvider: null,
      },
    },
    'example.com',
  ],
  [
    'single-port',
    { ...base, mode: 'single-port', webDomain: 'chat.example.com' },
    'example.com',
  ],
  [
    'behind-proxy',
    { ...base, mode: 'behind-proxy', webDomain: 'chat.example.com' },
    'example.com',
  ],
];
try {
  for (const [label, config, domain] of scenarios) {
    const rendered = renderEdgeCaddyfile({
      config,
      identityDomain: domain,
      dnsCredentials: null,
      adminSocketPath: join(directory, 'admin.sock'),
      backendUpstream: '127.0.0.1:3000',
    });
    if (rendered.includes('SOMS_') || rendered.includes('{env.')) {
      throw new Error(`${label} still contains an environment placeholder`);
    }
    assert.match(
      rendered,
      /storage file_system \{\s+root \/app\/data\/caddy\s+\}/,
      `${label}: Caddy storage must share the app data mount`,
    );
    assert.match(rendered, /persist_config off/, label);
    writeFileSync(join(directory, 'Caddyfile'), rendered);
    // Adapt only: public profiles must not provision storage or issue certificates.
    const result = spawnSync(
      caddy,
      [
        'adapt',
        '--config',
        join(directory, 'Caddyfile'),
        '--adapter',
        'caddyfile',
      ],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error(`${label}: ${result.stderr}`);
    const adapted = JSON.parse(result.stdout);
    assert.deepEqual(
      adapted.storage,
      { module: 'file_system', root: '/app/data/caddy' },
      `${label}: adapted storage must share the app data mount`,
    );
    assert.equal(adapted.admin.config.persist, false, label);
    console.log(`[caddy-render-check] ${label} — ok`);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
