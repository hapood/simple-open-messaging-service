import { afterEach, describe, expect, it, vi } from 'vitest';
import { BusinessException } from '../common/business.exception.js';
import { createDefaultEdgeConfig } from '../edge/edge-config.types.js';
import { DeploymentIdentityService } from './deployment-identity.service.js';

function fixture(initial: string | null = null) {
  let domain = initial;
  let config = createDefaultEdgeConfig();
  const settings = new Map<string, string>();
  settings.set('edge.config', JSON.stringify(config));
  const db = {
    execute: vi.fn(),
    query: {
      identityNamespace: { findFirst: vi.fn(async () => ({ id: 0, domain })) },
      systemSetting: {
        findFirst: vi.fn(async () => {
          const edge = settings.get('edge.config');
          const draft = settings.get('deployment.identity_draft');
          if (draft) return { value: draft };
          return edge ? { value: edge } : undefined;
        }),
      },
    },
    insert: vi.fn(() => ({
      values: (values: { key: string; value: string }) => ({
        onConflictDoUpdate: async ({ set }: { set: { value: string } }) => {
          settings.set(values.key, set.value);
        },
      }),
    })),
    delete: vi.fn(() => ({
      where: async () => {
        settings.delete('deployment.identity_draft');
      },
    })),
    update: vi.fn(() => ({
      set: (values: { domain?: string }) => ({
        where: async () => {
          if (values.domain !== undefined) domain = values.domain;
        },
      }),
    })),
    transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  return {
    db,
    service: new DeploymentIdentityService({ db } as never),
    configure: (value: typeof config) => {
      config = value;
      settings.set('edge.config', JSON.stringify(config));
    },
    settings,
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('DeploymentIdentityService', () => {
  it('starts unbound without domain or TLS environment configuration', async () => {
    const { service } = fixture();
    await service.initialize();
    expect(service.getState()).toEqual({ bound: false });
    expect(() => service.requireDomain()).toThrow(BusinessException);
    expect((await service.getOriginInfo()).primaryOrigin).toBeNull();
  });

  it('binds identity without provisioning TLS and requires confirmation for rebind', async () => {
    vi.stubEnv('SOMS_TLS_MODE', 'invalid-retired-input');
    const { service, db } = fixture();
    await expect(service.bindDomain('chat.example.com')).resolves.toEqual({
      domain: 'chat.example.com',
      previousDomain: null,
    });
    expect((await service.getOriginInfo()).primaryOrigin).toBeNull();
    await expect(service.bindDomain('other.example.com')).rejects.toThrow(
      BusinessException,
    );
    await service.bindDomain('other.example.com', { forceRebind: true });
    const restarted = new DeploymentIdentityService({ db } as never);
    await restarted.initialize();
    expect(restarted.getDomain()).toBe('other.example.com');
  });

  it('reads confirmed edge changes without a second publication setting or restart', async () => {
    const { service, configure } = fixture('example.com');
    expect((await service.getOriginInfo()).primaryOrigin).toBeNull();
    configure({
      ...createDefaultEdgeConfig(),
      mode: 'single-port',
      webDomain: 'chat.example.com',
      lanDomain: 'lan.example.com',
      httpsPort: 8443,
      tls: { mode: 'acme-dns', acmeEmail: null, dnsProvider: 'cloudflare' },
    });
    expect(await service.getOriginInfo()).toEqual({
      primaryDomain: 'example.com',
      primaryOrigin: 'https://chat.example.com:8443',
      lanDomain: 'lan.example.com',
      lanOrigin: 'https://lan.example.com:8443',
      servicePort: 8443,
      adminPort: null,
    });
    configure(createDefaultEdgeConfig());
    expect((await service.getOriginInfo()).primaryOrigin).toBeNull();
  });

  it('keeps a staged domain out of the effective identity until commit', async () => {
    const { service, settings, db } = fixture();
    await service.initialize();
    await expect(service.stageDomain('chat.example.com')).resolves.toEqual({
      domain: 'chat.example.com',
      previousDomain: null,
    });
    expect(service.getDomain()).toBeNull();
    expect(settings.has('deployment.identity_draft')).toBe(true);
    const draft = await service.getStagedDomain();
    await service.bindCapturedDomainInTx(db as never, draft!, null);
    expect(service.getDomain()).toBeNull();
    service.publishCommittedDomain(draft!.domain);
    expect(service.getDomain()).toBe('chat.example.com');
    expect(settings.has('deployment.identity_draft')).toBe(false);
  });

  it('discards a staged domain without binding it', async () => {
    const { service, settings, db } = fixture('chat.example.com');
    await service.initialize();
    await service.stageDomain('chat.example.com');
    await service.discardCapturedDraft(
      db as never,
      (await service.getStagedDomain())!,
    );
    expect(settings.has('deployment.identity_draft')).toBe(false);
    expect(service.getDomain()).toBe('chat.example.com');
  });

  it('does not treat a missing namespace-zero record as an unbound identity', async () => {
    const { service, db } = fixture();
    await service.initialize();
    db.query.identityNamespace.findFirst.mockResolvedValueOnce(
      undefined as never,
    );
    await expect(
      service.lockExpectedDomainInTx(db as never, null),
    ).rejects.toThrow('identity record is missing');
    expect(db.update).not.toHaveBeenCalled();
  });

  it.each(['127.0.0.1', '::1', 'https://example.com', 'example.com:443'])(
    'rejects invalid identity %s before database writes',
    async (domain) => {
      const { service, db } = fixture();
      await expect(service.bindDomain(domain)).rejects.toThrow(
        BusinessException,
      );
      expect(db.update).not.toHaveBeenCalled();
    },
  );
});
