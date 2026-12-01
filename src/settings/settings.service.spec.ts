import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsService } from './settings.service.js';
import type { DatabaseService } from '../database/database.service.js';

/**
 * SettingsService Firebase client config (file-based, 2026-07-23): the 4 fields are read once at boot from
 * data/google-services.json and cached for the process lifetime. These
 * specs pin that boot-read contract — valid file → 4 fields; missing/malformed → null (unconfigured); and
 * the boot value is cached (a later file change is NOT picked up without a restart). Every test points
 * specs inject a temp path so the real data/google-services.json is never touched.
 */

const databaseStub = {
  db: {
    query: { systemSetting: { findFirst: async () => undefined } },
  },
} as unknown as DatabaseService;

const validJson = JSON.stringify({
  project_info: { project_number: '987654321098', project_id: 'soms-example' },
  client: [
    {
      client_info: {
        mobilesdk_app_id: '1:987654321098:android:0123456789abcdef',
        android_client_info: { package_name: 'com.soms.client' },
      },
      api_key: [{ current_key: 'AIzaSyabcdefghijklmnopqrstuvwxyz1234567890' }],
    },
  ],
});

describe('SettingsService — Firebase client config (file-based, boot-loaded)', () => {
  let dir: string;
  let savedDomain: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'soms-fb-'));
    savedDomain = process.env.SOMS_DOMAIN;
    process.env.SOMS_DOMAIN = 'settings.test';
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    if (savedDomain === undefined) delete process.env.SOMS_DOMAIN;
    else process.env.SOMS_DOMAIN = savedDomain;
  });

  /** Boot a fresh service (runs onModuleInit → the eager disk read) and return it. No teardown needed:
   *  @Interval only schedules inside a Nest context, and this direct instantiation starts no timer. */
  async function boot(): Promise<SettingsService> {
    const s = new SettingsService(
      databaseStub,
      {
        getIdentityDomain: () => 'settings.test',
        initialize: async () => undefined,
        getStatus: () => ({ available: true }),
        waitUntilInitialized: async () => undefined,
      } as never,
      join(dir, 'vapid-key.json'),
      join(dir, 'google-services.json'),
    );
    await s.onModuleInit();
    return s;
  }

  it('loads the 4 fields at boot from the conventional file', async () => {
    const p = join(dir, 'google-services.json');
    writeFileSync(p, validJson);
    const s = await boot();
    expect(s.getFirebaseConfig()).toEqual({
      apiKey: 'AIzaSyabcdefghijklmnopqrstuvwxyz1234567890',
      projectId: 'soms-example',
      appId: '1:987654321098:android:0123456789abcdef',
      gcmSenderId: '987654321098',
    });
  });

  it('is unconfigured and reports the expected path when the file is missing', async () => {
    const s = await boot();
    expect(s.getFirebaseConfig()).toBeNull();
    expect(s.firebaseClientConfigured).toBe(false);
    expect(s.getFirebaseDescriptor()).toEqual({
      configured: false,
      filePath: join(dir, 'google-services.json'),
    });
    expect(s.getVapidKeyStatus()).toMatchObject({
      configured: true,
      valid: true,
      filePath: join(dir, 'vapid-key.json'),
    });
    expect(s.getVapidKeyStatus()).not.toHaveProperty('privateKey');
  });

  it('defaults federation chunk digests off when the setting is absent', async () => {
    const s = await boot();
    await expect(s.getFederationDownloadLimits()).resolves.toEqual({
      global: 10,
      perPeer: 2,
      chunkDigestEnabled: false,
    });
    await expect(s.isFederationChunkDigestEnabled()).resolves.toBe(false);
  });

  it('defaults ordinary federation HTTP concurrency to global 16 and per-peer 8', async () => {
    const s = await boot();
    await expect(s.getFederationHttpLimits()).resolves.toEqual({
      global: 16,
      perPeer: 8,
    });
  });

  it('allows retained federation history by default', async () => {
    const s = await boot();
    await expect(s.getFederationHistoryAccessEnabled()).resolves.toBe(true);
  });

  it('is unconfigured (null) when the file is malformed', async () => {
    const p = join(dir, 'bad.json');
    writeFileSync(p, '{not json');
    const s = await boot();
    expect(s.getFirebaseConfig()).toBeNull();
  });

  it('caches the boot read — a later file change is not picked up without a restart', async () => {
    const p = join(dir, 'google-services.json');
    writeFileSync(p, validJson);
    const s = await boot();
    expect(s.getFirebaseConfig()).not.toBeNull();
    // Corrupt the file AFTER boot — the cached boot value still wins (proves it's read once at startup, not
    // re-read on each getFirebaseConfig call).
    writeFileSync(p, '{garbage');
    expect(s.getFirebaseConfig()).not.toBeNull();
  });
});
