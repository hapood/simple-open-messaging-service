import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { createTestApp } from './support/app.js';
import { DatabaseService } from '../src/database/database.service.js';
import { EdgeService } from '../src/edge/edge.service.js';
import { CaddyAdminClient } from '../src/edge/caddy-admin.client.js';
import { createDefaultEdgeConfig } from '../src/edge/edge-config.types.js';
import { DeploymentIdentityService } from '../src/deployment-identity/deployment-identity.service.js';
import { KeypairService } from '../src/federation/keypair.service.js';
import {
  identityNamespace,
  profileNamespaceChangeFeed,
  profileNamespaceFeed,
} from '../src/database/schema.js';

vi.mock('../src/edge/edge-fatal.js', () => ({
  fatalEdgeFailure: () => {
    throw new Error('supervised restart');
  },
}));

/**
 * The admin confirmation endpoint is the only place a committed deployment identity is activated.
 * Its activation reloads the database-backed signer and announces the new self binding to local
 * clients, so it needs a real KeypairService together with the keys persisted at startup.
 */
describe('Confirmed deployment identity activation', () => {
  let app: NestFastifyApplication;
  let database: DatabaseService;
  let edge: EdgeService;
  const caddy = {
    getSocketPath: () => '/unused-identity-confirmation-caddy.sock',
    isReachable: vi.fn(async () => false),
    adaptCaddyfile: vi.fn(async () => ({ ok: true })),
    loadCaddyfile: vi.fn(async (_config: string) => undefined),
  };
  // Publisher 0 announcing its own binding (profile 0) to local clients.
  const SELF_BINDING = and(
    eq(profileNamespaceChangeFeed.publisherNamespaceId, 0),
    eq(profileNamespaceChangeFeed.profileNamespaceId, 0),
  );
  const selfBinding = () =>
    database.db.query.profileNamespaceChangeFeed.findFirst({
      where: SELF_BINDING,
    });

  beforeAll(async () => {
    ({ app, database } = await createTestApp((builder) => {
      builder.overrideProvider(CaddyAdminClient).useValue(caddy);
    }));
    edge = app.get(EdgeService);
    caddy.isReachable.mockResolvedValue(true);
  });
  afterAll(async () => app.close());

  it('announces the new self binding on the local client change feed', async () => {
    const identity = app.get(DeploymentIdentityService);
    const keypair = app.get(KeypairService);
    const previousDomain = keypair.getIdentityDomain();
    expect(await selfBinding()).toBeUndefined();

    await identity.stageDomain('candidate.example.com', { forceRebind: true });
    const pending = await edge.apply({ config: createDefaultEdgeConfig() });
    // Staging and applying change nothing that a client can observe.
    expect(await selfBinding()).toBeUndefined();
    expect(keypair.getIdentityDomain()).toBe(previousDomain);

    const response = await request(app.getHttpServer())
      .post('/api/v1/admin/deployment/edge/confirm')
      .send({ applyId: pending.applyId, confirmToken: pending.confirmToken });
    expect(response.status).toBe(200);

    expect(identity.getDomain()).toBe('candidate.example.com');
    expect(
      (
        await database.db.query.identityNamespace.findFirst({
          where: eq(identityNamespace.id, 0),
        })
      )?.domain,
    ).toBe('candidate.example.com');
    // Activation reloads the signer under the committed domain before announcing it.
    expect(keypair.getIdentityDomain()).toBe('candidate.example.com');
    expect(await selfBinding()).toBeDefined();
    // Namespace 0 is the publisher itself; it has no profile feed to wake.
    expect(
      await database.db.query.profileNamespaceFeed.findFirst({
        where: eq(profileNamespaceFeed.namespaceId, 0),
      }),
    ).toBeUndefined();
  });
});
