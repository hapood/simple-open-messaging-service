import { describe, expect, it, vi } from 'vitest';
import {
  TurnSettingsService,
  TURN_CONFIG_SECRET_KEY,
} from './turn-settings.service.js';
import { defaultTurnConfig } from './turn-config.js';
import { BusinessCode } from '../common/business-code.js';
import { CallsController } from '../controller/calls.controller.js';

vi.mock('../auth/jwt-secret.js', () => ({
  resolveFileSecret: () => 'isolated-turn-settings-test-key',
  reportGeneratedSecrets: () => {},
}));
vi.mock('../common/startup-config.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../common/startup-config.js')>();
  return { ...actual, readStartupConfig: () => actual.parseStartupConfig({}) };
});

function harness() {
  let envelope: string | undefined;
  const values = vi.fn((row: { key: string; envelope: string }) => ({
    onConflictDoUpdate: async () => {
      expect(row.key).toBe(TURN_CONFIG_SECRET_KEY);
      envelope = row.envelope;
    },
  }));
  const execute = vi.fn(async () => undefined);
  const db = {
    execute,
    query: {
      encryptedSecret: {
        findFirst: async () => (envelope ? { envelope } : undefined),
      },
    },
    insert: () => ({ values }),
  };
  return {
    service: new TurnSettingsService({
      db: {
        ...db,
        transaction: async <T>(
          operation: (tx: typeof db) => Promise<T>,
        ): Promise<T> => operation(db),
      },
    } as never),
    values,
    execute,
    envelope: () => envelope,
    corrupt: () => {
      envelope = '{}';
    },
  };
}

describe('TurnSettingsService', () => {
  it('defaults to P2P-only without persisted settings', async () => {
    expect(await harness().service.iceServers(7)).toEqual({ iceServers: [] });
  });

  it('round-trips one encrypted configuration and applies updates on the next request', async () => {
    const h = harness();
    const config = {
      ...defaultTurnConfig(),
      turnUrls: ['turn:relay.example'],
      restSecret: 'private-relay-secret',
    };
    await h.service.setConfig(config);
    expect(h.envelope()).not.toContain('private-relay-secret');
    expect(h.envelope()).not.toContain('relay.example');
    expect(await h.service.getConfig()).toEqual(config);
    expect((await h.service.iceServers(7)).iceServers[0]).toMatchObject({
      urls: 'turn:relay.example',
      username: expect.stringMatching(/:7$/),
    });
    await h.service.setConfig(defaultTurnConfig());
    expect(await h.service.iceServers(7)).toEqual({ iceServers: [] });
  });

  it('rejects invalid writes and does not mask ciphertext corruption', async () => {
    const h = harness();
    await expect(
      h.service.setConfig({ ...defaultTurnConfig(), restSecret: 'partial' }),
    ).rejects.toThrow('must both be set');
    expect(h.values).not.toHaveBeenCalled();
    h.corrupt();
    await expect(h.service.iceServers(7)).rejects.toThrow();
  });

  it('preserves an omitted secret, replaces an explicit secret, and never returns either', async () => {
    const h = harness();
    const fields = {
      stunUrls: ['stun:relay.example'],
      turnUrls: ['turn:relay.example'],
      ttlSeconds: 600,
    };
    const saved = await h.service.updateConfig({
      ...fields,
      restSecret: 'original-secret',
    });
    expect(saved).toEqual({ ...fields, secretConfigured: true });
    expect(await h.service.getDescriptor()).toEqual(saved);
    const preserved = await h.service.updateConfig({
      ...fields,
      ttlSeconds: 1200,
    });
    expect(preserved).toEqual({
      ...fields,
      ttlSeconds: 1200,
      secretConfigured: true,
    });
    expect((await h.service.getConfig()).restSecret).toBe('original-secret');
    await h.service.updateConfig({
      ...fields,
      restSecret: 'replacement-secret',
    });
    expect((await h.service.getConfig()).restSecret).toBe('replacement-secret');
    expect(h.execute).toHaveBeenCalledTimes(3);
    expect(await h.service.getDescriptor()).not.toHaveProperty('restSecret');
  });

  it('requires explicit clearing when disabling and retains independent STUN configuration', async () => {
    const h = harness();
    const fields = {
      stunUrls: ['stun:relay.example'],
      turnUrls: ['turn:relay.example'],
      ttlSeconds: 600,
    };
    await h.service.updateConfig({ ...fields, restSecret: 'secret' });
    const before = h.envelope();
    for (const update of [
      { ...fields, restSecret: null },
      { ...fields, turnUrls: [] },
    ]) {
      await expect(h.service.updateConfig(update)).rejects.toMatchObject({
        bizCode: BusinessCode.VALIDATION_FAILED,
      });
      expect(h.envelope()).toBe(before);
    }
    expect(
      await h.service.updateConfig({
        ...fields,
        turnUrls: [],
        restSecret: null,
      }),
    ).toEqual({
      ...fields,
      turnUrls: [],
      secretConfigured: false,
    });
    expect(await h.service.iceServers(7)).toEqual({
      iceServers: [{ urls: 'stun:relay.example' }],
    });
  });

  it('rejects enabling without an existing secret and unsafe updates without persisting them', async () => {
    const h = harness();
    for (const update of [
      { stunUrls: [], turnUrls: ['turn:relay.example'], ttlSeconds: 600 },
      { ...defaultTurnConfig(), ttlSeconds: 0 },
      { ...defaultTurnConfig(), stunUrls: ['https://not-stun.example'] },
    ]) {
      await expect(h.service.updateConfig(update)).rejects.toThrow();
    }
    expect(h.values).not.toHaveBeenCalled();
  });

  it('keeps the authenticated ICE endpoint asynchronous', async () => {
    const h = harness();
    const controller = new CallsController({} as never, h.service);
    const response = controller.iceServers({ user: { userId: 7 } } as never);
    expect(response).toBeInstanceOf(Promise);
    expect(await response).toEqual({ iceServers: [] });
  });
});
