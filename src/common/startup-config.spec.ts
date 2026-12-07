import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseStartupConfig, readStartupConfig } from './startup-config.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'soms-startup-'));
  mkdirSync(join(root, 'data'));
  vi.spyOn(process, 'cwd').mockReturnValue(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function write(value: unknown) {
  writeFileSync(join(root, 'data', 'startup.json'), JSON.stringify(value));
}

describe('startup configuration', () => {
  it('defaults a missing file to the complete secure production contract', () => {
    expect(readStartupConfig()).toEqual({
      mode: 'production',
      listener: {
        port: 3000,
        socketPath: null,
        tlsCert: null,
        tlsKey: null,
        trustedProxyCidrs: [],
      },
      database: {
        host: '127.0.0.1',
        port: 5432,
        name: 'soms',
        user: 'soms',
        tls: false,
        caFile: null,
        poolMax: 10,
        connectRetries: 5,
        connectBaseDelayMs: 500,
        connectMaxDelayMs: 5000,
        waitTimeoutSec: 60,
      },
      logging: {
        maxSizeBytes: 52428800,
        retentionDays: 7,
        ringBufferSize: 2000,
        historyScanBytes: 67108864,
        query: false,
      },
      diagnostics: { executionSampleRate: 0 },
      durableTask: { maxConcurrency: 8 },
      federation: {
        allowInsecureHttp: false,
        rootKeyLifetimeMs: 3650 * 24 * 3600000,
        signingKeyLifetimeMs: 30 * 24 * 3600000,
        clockSkewBudgetMs: 600000,
        successorPrepublicationMs: 86400000,
        predecessorRetentionMs: 86400000,
        keyRefreshPollMs: 60000,
        forwardedResourcePolicy: 'trust',
        additionalCaFile: null,
      },
      swaggerEnabled: false,
      runtime: 'standalone',
      push: { httpsProxy: null },
    });
  });

  it('merges partial objects and rereads files without sharing returned state', () => {
    write({
      mode: 'development',
      listener: { port: 4000 },
      federation: { allowInsecureHttp: true },
    });
    const first = readStartupConfig();
    expect(first.listener.port).toBe(4000);
    expect(first.listener.tlsCert).toBeNull();
    expect(first.swaggerEnabled).toBe(false);
    first.listener.trustedProxyCidrs.push('127.0.0.0/8');
    expect(readStartupConfig().listener.trustedProxyCidrs).toEqual([]);
    write({ mode: 'test', listener: { port: 5000 } });
    expect(readStartupConfig().listener.port).toBe(5000);
  });

  it.each([
    null,
    [],
    1,
    { unknown: true },
    { listener: { unknown: true } },
    { database: { url: 'secret' } },
    { push: { privateKey: 'secret' } },
    { mode: 'staging' },
    { runtime: 'container' },
    { listener: null },
    { listener: { port: '3000' } },
    { listener: { port: 0 } },
    { listener: { port: 65536 } },
    { listener: { socketPath: 'relative.sock' } },
    { listener: { socketPath: '/tmp/bad path' } },
    { listener: { socketPath: `/${'a'.repeat(100)}` } },
    { listener: { tlsCert: '' } },
    { listener: { tlsCert: '/cert.pem' } },
    {
      listener: {
        socketPath: '/run/backend.sock',
        tlsCert: '/cert',
        tlsKey: '/key',
      },
    },
    { listener: { trustedProxyCidrs: '127.0.0.1/32' } },
    { listener: { trustedProxyCidrs: ['bad'] } },
    { listener: { trustedProxyCidrs: [''] } },
    { database: { host: '' } },
    { database: { host: 'postgres://user:secret@host/db' } },
    { database: { host: 'db host' } },
    { database: { port: 0 } },
    { database: { port: 65536 } },
    { database: { port: '5432' } },
    { database: { name: '' } },
    { database: { name: ' db' } },
    { database: { user: '' } },
    { database: { user: 'user\u0000' } },
    { database: { password: 'secret' } },
    { database: { tls: 'false' } },
    { database: { caFile: '/ca' } },
    { database: { poolMax: -1 } },
    { database: { connectRetries: 1.5 } },
    { database: { connectBaseDelayMs: 6000 } },
    { database: { connectMaxDelayMs: 2147483648 } },
    { logging: { ringBufferSize: 0 } },
    { logging: { maxSizeBytes: Number.MAX_SAFE_INTEGER + 1 } },
    { logging: { query: 1 } },
    { diagnostics: { executionSampleRate: -0.1 } },
    { diagnostics: { executionSampleRate: 1.1 } },
    { durableTask: { maxConcurrency: 0 } },
    { federation: { allowInsecureHttp: true } },
    { federation: { forwardedResourcePolicy: 'ignore' } },
    { federation: { rootKeyLifetimeMs: 0 } },
    { federation: { keyRefreshPollMs: 999 } },
    { federation: { successorPrepublicationMs: 1 } },
    { federation: { predecessorRetentionMs: 1 } },
    { federation: { signingKeyLifetimeMs: 86400000 * 2 + 600000 } },
    { swaggerEnabled: 'true' },
    { push: { httpsProxy: 'socks://localhost:1080' } },
    { push: { httpsProxy: 'https://user:password@proxy.example' } },
    { push: { httpsProxy: 'https://proxy.example/?token=secret' } },
  ])('rejects invalid or unknown settings (%#)', (value) => {
    write(value);
    expect(() => readStartupConfig()).toThrow('Invalid startup configuration');
  });

  it('accepts explicit settings while preserving federation policy constraints', () => {
    write({
      mode: 'test',
      runtime: 'docker',
      swaggerEnabled: true,
      listener: {
        socketPath: '/run/soms/backend.sock',
        trustedProxyCidrs: ['127.0.0.0/8', '::1/128'],
      },
      database: { tls: true, caFile: 'data/ca.pem' },
      federation: {
        allowInsecureHttp: true,
        forwardedResourcePolicy: 'rebuild',
        keyRefreshPollMs: 1000,
      },
      diagnostics: { executionSampleRate: 0.25 },
      push: { httpsProxy: 'http://proxy.example:8080' },
    });
    const config = readStartupConfig();
    expect(config.listener.socketPath).toBe('/run/soms/backend.sock');
    expect(config.federation.forwardedResourcePolicy).toBe('rebuild');
    expect(config.diagnostics.executionSampleRate).toBe(0.25);
    expect(config.database.tls).toBe(true);
  });

  it('rejects non-finite numbers in the typed parser', () => {
    expect(() =>
      parseStartupConfig({ diagnostics: { executionSampleRate: NaN } }),
    ).toThrow();
    expect(() =>
      parseStartupConfig({ logging: { retentionDays: Infinity } }),
    ).toThrow();
  });

  it('fails closed on malformed JSON or unreadable paths without echoing contents', () => {
    writeFileSync(join(root, 'data', 'startup.json'), '{"password":"private');
    expect(() => readStartupConfig()).toThrow(
      'Invalid JSON in data/startup.json',
    );
    rmSync(join(root, 'data', 'startup.json'));
    mkdirSync(join(root, 'data', 'startup.json'));
    expect(() => readStartupConfig()).toThrow('Cannot read data/startup.json');
  });
});
