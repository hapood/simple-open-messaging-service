// One compiled SOMS instance per process and cwd/data root. Application settings
// and secrets use the normal files; disposable routing controls use a CLI file.
// Readiness is reported over stdout, shutdown over SIGTERM.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { DatabaseService } from '../src/database/database.service.js';
import { identityNamespace } from '../src/database/schema.js';
import { KeypairService } from '../src/federation/keypair.service.js';
import { DiscoveryService } from '../src/federation/discovery.service.js';
import {
  makeInMemoryKeypair,
  type FederationProcessConfig,
} from './federation-harness.js';
import { readStartupConfig } from '../src/common/startup-config.js';
import { DeploymentIdentityService } from '../src/deployment-identity/deployment-identity.service.js';
import { E2E_PROGRAM_ROOT } from './support/program-paths.js';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

async function main(): Promise<void> {
  if (process.argv[2] !== '--harness-config' || !process.argv[3]) {
    throw new Error('Expected --harness-config <file>');
  }
  const harness = JSON.parse(
    readFileSync(process.argv[3], 'utf8'),
  ) as FederationProcessConfig;
  const { domain, routes } = harness;
  if (!domain || !routes || typeof harness.realKeypair !== 'boolean') {
    throw new Error('Invalid federation harness configuration');
  }
  const { listener } = readStartupConfig();
  const port = listener.port;
  if (harness.caFile) {
    setDefaultCACertificates([
      ...getCACertificates('default'),
      readFileSync(harness.caFile, 'utf8'),
    ]);
  }

  // Lifecycle suites keep the database-backed signer; other suites use stable fixture keys.
  const overrides = harness.realKeypair
    ? (builder: ReturnType<typeof Test.createTestingModule>) => builder
    : (builder: ReturnType<typeof Test.createTestingModule>) =>
        builder
          .overrideProvider(KeypairService)
          .useValue(makeInMemoryKeypair(domain));

  const moduleRef = await overrides(
    Test.createTestingModule({
      imports: [AppModule],
    }),
  ).compile();
  const { installFixedFederationTransport } = await import(
    pathToFileURL(
      join(E2E_PROGRAM_ROOT, 'test/support/fixed-federation-transport.mjs'),
    ).href
  );
  installFixedFederationTransport(moduleRef.get(DiscoveryService), routes);
  // The in-memory keypair bypasses the real KeypairService bootstrap, which is now the
  // component that creates the local IdentityNamespace(id=0) row (the WIP root-identity
  // redesign moved it there). Seed it here exactly as bootstrapOrLoad would, so Profile
  // and namespace-0 foreign keys hold for the in-memory path too.
  // Domain changes use the application identity API rather than a startup override.
  await moduleRef
    .get(DeploymentIdentityService)
    .bindDomain(domain, { forceRebind: true });
  if (!harness.realKeypair) {
    const database = moduleRef.get(DatabaseService, { strict: false });
    await database.db
      .insert(identityNamespace)
      .values({
        id: 0,
        domain,
        rootPublicKey: null,
        identityPinnedAt: null,
        signingKeyCreatedAt: 0,
      })
      .onConflictDoNothing();
  }
  // TLS is configured exactly like an ordinary file-backed SOMS listener.
  const tlsCertPath = listener.tlsCert;
  const tlsKeyPath = listener.tlsKey;
  const adapter =
    tlsCertPath && tlsKeyPath
      ? new FastifyAdapter({
          https: {
            cert: readFileSync(tlsCertPath),
            key: readFileSync(tlsKeyPath),
          },
        })
      : new FastifyAdapter();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(adapter);
  app.useLogger(moduleRef.get(Logger, { strict: false }));
  await configureApp(app, adapter);
  const activeRequests = new Map<string, { method: string; url: string }>();
  if (harness.debug) {
    adapter.getInstance().addHook('onRequest', async (request, reply) => {
      activeRequests.set(request.id, {
        method: request.method,
        url: request.url,
      });
      reply.raw.once('close', () => activeRequests.delete(request.id));
    });
  }
  await app.listen(port, '0.0.0.0');
  // Signal readiness to the harness (which awaits this exact line on stdout).
  console.log(`FED_APP_READY ${port}`);

  if (harness.debug) {
    // Phase timings distinguish task-drain stalls from the HTTP adapter waiting
    // on inbound connections. Instrument only the isolated test application.
    const lifecycle = app as unknown as Record<
      string,
      (...args: unknown[]) => Promise<void>
    >;
    for (const phase of [
      'callDestroyHook',
      'callBeforeShutdownHook',
      'dispose',
      'callShutdownHook',
    ]) {
      const original = lifecycle[phase].bind(app);
      lifecycle[phase] = async (...args) => {
        const started = Date.now();
        console.log(
          `FED_APP_CLOSE_BEGIN ${phase}`,
          JSON.stringify([...activeRequests.values()]),
        );
        try {
          await original(...args);
        } finally {
          console.log(`FED_APP_CLOSE_END ${phase} ${Date.now() - started}ms`);
        }
      };
    }
  }

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      await app.close();
    } catch (error) {
      console.error('FED_APP_CLOSE_ERROR', error);
      process.exit(1);
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((e: unknown) => {
  console.error('FED_APP_ERROR', (e as Error)?.stack ?? String(e));
  process.exit(1);
});
