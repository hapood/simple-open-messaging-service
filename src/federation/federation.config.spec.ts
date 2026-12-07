import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFederationRuntimeConfig } from './federation.config.js';

const startup = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../common/startup-config.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../common/startup-config.js')>();
  return {
    ...actual,
    readStartupConfig: () => actual.parseStartupConfig(startup.value),
  };
});
afterEach(() => {
  startup.value = {};
});

describe('federation configuration', () => {
  it('loads default typed startup configuration without a domain', () => {
    expect(loadFederationRuntimeConfig()).toMatchObject({
      allowInsecureHttp: false,
      forwardedResourcePolicy: 'trust',
      peerKeyRefreshPollMs: 60_000,
      rootKey: { lifetimeMs: 3650 * 24 * 3_600_000 },
    });
  });

  it('maps explicit lifecycle and policy settings', () => {
    startup.value = {
      federation: {
        forwardedResourcePolicy: 'rebuild',
        rootKeyLifetimeMs: 5000,
        signingKeyLifetimeMs: 600,
        clockSkewBudgetMs: 10,
        successorPrepublicationMs: 100,
        predecessorRetentionMs: 100,
        keyRefreshPollMs: 2000,
      },
    };
    expect(loadFederationRuntimeConfig()).toMatchObject({
      forwardedResourcePolicy: 'rebuild',
      rootKey: { lifetimeMs: 5000 },
      signingKey: {
        lifetimeMs: 600,
        clockSkewBudgetMs: 10,
        successorPrepublicationMs: 100,
        predecessorRetentionMs: 100,
      },
      peerKeyRefreshPollMs: 2000,
    });
  });

  it('rejects an unknown forwarded resource policy', () => {
    startup.value = { federation: { forwardedResourcePolicy: 'passthrough' } };
    expect(() => loadFederationRuntimeConfig()).toThrow(
      'forwardedResourcePolicy',
    );
  });

  it('fails closed if insecure federation is enabled in production', () => {
    startup.value = {
      mode: 'production',
      federation: { allowInsecureHttp: true },
    };
    expect(() => loadFederationRuntimeConfig()).toThrow('forbidden');
  });

  it('allows explicit insecure transport outside production', () => {
    startup.value = {
      mode: 'development',
      federation: { allowInsecureHttp: true },
    };
    expect(loadFederationRuntimeConfig().allowInsecureHttp).toBe(true);
  });
});
