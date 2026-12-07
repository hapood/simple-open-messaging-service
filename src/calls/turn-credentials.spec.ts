import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { mintTurnCredential, buildIceServers } from './turn-credentials.js';
import {
  DEFAULT_TURN_TTL_SECONDS,
  defaultTurnConfig,
  parseTurnConfig,
} from './turn-config.js';

describe('mintTurnCredential', () => {
  it('encodes expiry and user ID with the coturn HMAC-SHA1 convention', () => {
    const credential = mintTurnCredential('test-secret', 42, 600, 1_000_000);
    expect(credential.username).toBe('1000600:42');
    expect(credential.credential).toBe(
      createHmac('sha1', 'test-secret').update('1000600:42').digest('base64'),
    );
    expect(mintTurnCredential('test-secret', 43, 600, 1_000_000)).not.toEqual(
      credential,
    );
  });
});

describe('buildIceServers', () => {
  it('returns empty ICE servers for an unconfigured deployment', () => {
    expect(buildIceServers(defaultTurnConfig(), 7, 1_000_000)).toEqual({
      iceServers: [],
    });
    expect(DEFAULT_TURN_TTL_SECONDS).toBe(3600);
  });

  it('returns STUN-only configuration', () => {
    expect(
      buildIceServers(
        { ...defaultTurnConfig(), stunUrls: ['stun:relay.example:3478'] },
        7,
      ).iceServers,
    ).toEqual([{ urls: 'stun:relay.example:3478' }]);
  });

  it('adds per-user credentials without exposing the REST secret', () => {
    const config = parseTurnConfig({
      stunUrls: ['stun:relay.example:3478'],
      turnUrls: [
        'turn:relay.example:3478?transport=udp',
        'turns:relay.example:5349?transport=tcp',
      ],
      restSecret: 'test-secret',
      ttlSeconds: 600,
    });
    const result = buildIceServers(config, 7, 1_000_000);
    expect(result.iceServers).toEqual([
      { urls: 'stun:relay.example:3478' },
      {
        urls: config.turnUrls,
        ...mintTurnCredential('test-secret', 7, 600, 1_000_000),
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('test-secret');
  });

  it.each([
    { turnUrls: ['turn:relay.example'] },
    { restSecret: 'test-secret' },
  ])('rejects partial relay configuration: %j', (partial) => {
    const config = { ...defaultTurnConfig(), ...partial };
    expect(() => parseTurnConfig(config)).toThrow('must both be set');
    expect(() => buildIceServers(config, 7)).toThrow('must both be set');
  });

  it.each([0, -1, 1.5, Infinity, '600'])(
    'rejects invalid TTL %s',
    (ttlSeconds) => {
      expect(() =>
        parseTurnConfig({ ...defaultTurnConfig(), ttlSeconds }),
      ).toThrow('TTL');
    },
  );

  it('rejects corrupt URLs and secret values', () => {
    expect(() =>
      parseTurnConfig({
        ...defaultTurnConfig(),
        stunUrls: ['https://relay.example'],
      }),
    ).toThrow('URLs');
    expect(() =>
      parseTurnConfig({ ...defaultTurnConfig(), restSecret: ' ' }),
    ).toThrow('secret');
  });
});
