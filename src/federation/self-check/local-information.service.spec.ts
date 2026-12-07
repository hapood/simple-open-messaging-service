import { describe, expect, it, vi } from 'vitest';
import { LocalInformationService } from './local-information.service.js';

vi.mock('../../common/startup-config.js', () => ({
  readStartupConfig: () => ({ federation: { allowInsecureHttp: true } }),
}));

vi.mock('../../auth/jwt-secret.js', () => ({
  resolveFileSecret: () => 'isolated-local-info-test-key',
  reportGeneratedSecrets: () => {},
}));

const identity = {
  getOriginInfo: async () => ({ primaryOrigin: null, lanDomain: null }),
};
const database = {
  db: { query: { systemSetting: { findFirst: async () => undefined } } },
};

describe('LocalInformationService', () => {
  it('reads public local facts only and never invokes private-key or probe methods', async () => {
    const keys = {
      getStatus: () => ({ available: true }),
      getIdentityDomain: () => 'local.test',
      getKeyId: () => 'local.test/key',
      getPublicKeyB64: () => 'public',
      getRootPublicKeyB64: () => 'root-public',
      getCreatedAt: () => 1000,
      getRootEpochs: () => [],
      getSigningKeyCertificates: () => [],
      getPrivateKey: vi.fn(() => {
        throw new Error('private key accessed');
      }),
    };
    const network = {
      local: vi.fn(() => ({ runtime: 'docker', interfaces: [] })),
      probe: vi.fn(),
    };
    const result = await new LocalInformationService(
      keys as never,
      network as never,
      identity as never,
      database as never,
    ).get();
    expect(result.identity).toMatchObject({
      namespaceId: 0,
      domain: 'local.test',
      publicKey: 'public',
      rootPublicKey: 'root-public',
    });
    expect(result.configuration.insecureHttp).toBe(true);
    expect(keys.getPrivateKey).not.toHaveBeenCalled();
    expect(network.probe).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('privateKey');
  });
  it('still returns runtime information when identity is unavailable', async () => {
    const keys = { getStatus: () => ({ available: false }) };
    const network = { local: () => ({ runtime: 'unknown', interfaces: [] }) };
    expect(
      await new LocalInformationService(
        keys as never,
        network as never,
        identity as never,
        database as never,
      ).get(),
    ).toMatchObject({ identity: null, runtime: 'unknown' });
  });
});
