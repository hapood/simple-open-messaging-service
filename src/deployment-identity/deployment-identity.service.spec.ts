import { afterEach, describe, expect, it, vi } from 'vitest';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { DeploymentIdentityService } from './deployment-identity.service.js';

function makeFakeDatabase(initial: {
  namespaceDomain?: string | null;
  hasNamespaceRow?: boolean;
  publication?: string | null;
}) {
  let hasRow = initial.hasNamespaceRow ?? false;
  let domain: string | null = initial.namespaceDomain ?? null;
  let publication = initial.publication ?? null;

  const db = {
    execute: vi.fn().mockResolvedValue({ rows: [] }),
    query: {
      identityNamespace: {
        findFirst: vi.fn(async () => (hasRow ? { id: 0, domain } : undefined)),
      },
      systemSetting: {
        findFirst: vi.fn(async () =>
          publication !== null ? { value: publication } : undefined,
        ),
      },
    },
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: { domain?: string | null; key?: string; value?: string }) => {
        const op = {
          onConflictDoUpdate: async () => {
            if (values.key === 'publication' && values.value) publication = values.value;
          },
        };
        if (values.key === 'publication' && values.value) {
          publication = values.value;
          return op;
        }
        hasRow = true;
        if (values.domain !== undefined) domain = values.domain;
        return op;
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((values: { domain?: string }) => ({
        where: vi.fn(async () => {
          if (values.domain !== undefined) {
            domain = values.domain;
          }
        }),
      })),
    })),
    transaction: async (fn: (tx: typeof db) => unknown) => fn(db),
  };

  return {
    database: { db },
    getDomain: () => domain,
  };
}

describe('DeploymentIdentityService', () => {
  const savedTls = process.env.SOMS_TLS_MODE;
  const savedCert = process.env.CADDY_CERT_MODE;
  const savedDns = process.env.CADDY_DNS_DIRECTIVE;

  afterEach(() => {
    if (savedTls === undefined) delete process.env.SOMS_TLS_MODE;
    else process.env.SOMS_TLS_MODE = savedTls;
    if (savedCert === undefined) delete process.env.CADDY_CERT_MODE;
    else process.env.CADDY_CERT_MODE = savedCert;
    if (savedDns === undefined) delete process.env.CADDY_DNS_DIRECTIVE;
    else process.env.CADDY_DNS_DIRECTIVE = savedDns;
  });

  it('starts unbound when IdentityNamespace(0) has null domain', async () => {
    const { database } = makeFakeDatabase({ hasNamespaceRow: false });
    const svc = new DeploymentIdentityService(database as never);
    await svc.initialize();

    expect(svc.isBound()).toBe(false);
    expect(svc.getDomain()).toBeNull();
    expect(svc.getState()).toEqual({ bound: false });
    expect(svc.getPublication()).toEqual({ phase: 'unset' });

    try {
      svc.requireDomain();
      expect.unreachable('expected IDENTITY_NOT_CONFIGURED');
    } catch (err) {
      expect(err).toBeInstanceOf(BusinessException);
      expect((err as BusinessException).bizCode).toBe(
        BusinessCode.IDENTITY_NOT_CONFIGURED,
      );
    }
  });

  it('loads bound domain on startup and supports first-time bind + explicit rebind', async () => {
    process.env.SOMS_TLS_MODE = 'standard';
    process.env.CADDY_CERT_MODE = 'alpn';
    const { database, getDomain } = makeFakeDatabase({
      hasNamespaceRow: true,
      namespaceDomain: null,
    });
    const svc = new DeploymentIdentityService(database as never);
    await svc.initialize();

    const first = await svc.bindDomain('chat.example.com');
    expect(first).toEqual({ domain: 'chat.example.com', previousDomain: null });
    expect(svc.requireDomain()).toBe('chat.example.com');
    expect(getDomain()).toBe('chat.example.com');

    await expect(svc.bindDomain('other.example.com')).rejects.toThrow(
      BusinessException,
    );

    const rebind = await svc.bindDomain('other.example.com', {
      forceRebind: true,
    });
    expect(rebind).toEqual({
      domain: 'other.example.com',
      previousDomain: 'chat.example.com',
    });
    expect(svc.getDomain()).toBe('other.example.com');
    expect(svc.getPublication()).toMatchObject({
      phase: 'serving',
      mode: 'port443',
      domain: 'other.example.com',
      origin: 'https://other.example.com',
    });
  });

  it('reads publication and advertises an origin only while serving', async () => {
    const unconfigured = makeFakeDatabase({ hasNamespaceRow: false });
    const svc1 = new DeploymentIdentityService(unconfigured.database as never);
    await svc1.initialize();
    await expect(svc1.getOriginInfo()).resolves.toEqual({
      primaryDomain: null,
      primaryOrigin: null,
      lanDomain: null,
      lanOrigin: null,
      servicePort: null,
      adminPort: null,
    });

    const configured = makeFakeDatabase({
      hasNamespaceRow: true,
      namespaceDomain: 'example.com',
      publication: JSON.stringify({
        phase: 'serving',
        mode: 'dns',
        domain: 'example.com',
        origin: 'https://example.com:7667',
        port: 7667,
      }),
    });
    const svc2 = new DeploymentIdentityService(configured.database as never);
    await svc2.initialize();
    await expect(svc2.getOriginInfo()).resolves.toEqual({
      primaryDomain: 'example.com',
      primaryOrigin: 'https://example.com:7667',
      lanDomain: null,
      lanOrigin: null,
      servicePort: 7667,
      adminPort: null,
    });
  });
});
