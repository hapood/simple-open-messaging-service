import { HttpStatus, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, eq, gt, sql } from 'drizzle-orm';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { DatabaseService } from '../database/database.service.js';
import {
  account,
  identityNamespace,
  systemSetting,
} from '../database/schema.js';
import { isValidSomfpDomain } from '../common/account.js';
import { applyEdge } from '../edge/apply-edge.js';
import { EdgeConfigError } from '../edge/caddyfile-renderer.js';
import {
  PUBLICATION_SETTING_KEY,
  publicationForDomain,
  readPublication,
  serializePublication,
  type Publication,
} from '../edge/publication.js';

export type DeploymentIdentityState =
  | { bound: false }
  | { bound: true; domain: string };

export interface DeploymentOriginInfo {
  primaryDomain: string | null;
  primaryOrigin: string | null;
  lanDomain: string | null;
  lanOrigin: string | null;
  servicePort: number | null;
  adminPort: number | null;
}

const DEPLOYMENT_IDENTITY_LOCK = sql`SELECT pg_advisory_xact_lock(907302)`;

/**
 * Single authoritative source for this installation's deployment identity domain
 * (IdentityNamespace(0).domain) and database-backed origin configuration.
 */
@Injectable()
export class DeploymentIdentityService implements OnModuleInit {
  private readonly logger = new Logger(DeploymentIdentityService.name);
  private state: DeploymentIdentityState = { bound: false };
  private publication: Publication = { phase: 'unset' };
  private initialized = false;
  private initPromise: Promise<void> | undefined;

  constructor(private readonly database: DatabaseService) {}

  async onModuleInit(): Promise<void> {
    await this.initialize();
  }

  async initialize(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.loadFromDatabase();
    }
    return this.initPromise;
  }

  private async loadFromDatabase(): Promise<void> {
    const loaded = await this.database.db.transaction(async (tx) => {
      await tx.execute(DEPLOYMENT_IDENTITY_LOCK);
      const existing = await tx.query.identityNamespace.findFirst({
        where: eq(identityNamespace.id, 0),
        columns: { id: true, domain: true },
      });
      if (!existing) {
        await tx.insert(identityNamespace).values({
          id: 0,
          domain: null,
          rootPublicKey: null,
          identityPinnedAt: null,
          signingKeyCreatedAt: 0,
        });
      }
      const row = existing ?? { id: 0, domain: null as string | null };
      const setting = await tx.query.systemSetting.findFirst({
        where: eq(systemSetting.key, PUBLICATION_SETTING_KEY),
        columns: { value: true },
      });
      return { domain: row.domain, raw: setting?.value ?? null };
    });

    if (loaded.domain) {
      this.state = { bound: true, domain: loaded.domain };
    } else {
      this.state = { bound: false };
    }
    this.publication = readPublication(loaded.raw, loaded.domain);
    this.initialized = true;
    this.logger.log(`publication ${this.publication.phase}`);
  }

  /** `unset` or `serving`. Startup only reads this. */
  getPublication(): Publication {
    return this.publication;
  }

  getState(): DeploymentIdentityState {
    return this.state;
  }

  isBound(): boolean {
    return this.state.bound;
  }

  getDomain(): string | null {
    return this.state.bound ? this.state.domain : null;
  }

  requireDomain(): string {
    if (!this.state.bound) {
      throw new BusinessException(
        BusinessCode.IDENTITY_NOT_CONFIGURED,
        'deployment identity domain is not configured',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.state.domain;
  }

  /**
   * Client origins follow publication. `unset` advertises no HTTPS URL.
   */
  async getOriginInfo(): Promise<DeploymentOriginInfo> {
    if (!this.initialized) {
      await this.initialize();
    }
    const identityDomain = this.getDomain();
    if (this.publication.phase !== 'serving') {
      return {
        primaryDomain: identityDomain,
        primaryOrigin: null,
        lanDomain: null,
        lanOrigin: null,
        servicePort: null,
        adminPort: null,
      };
    }
    return {
      primaryDomain: identityDomain,
      primaryOrigin: this.publication.origin,
      lanDomain: null,
      lanOrigin: null,
      servicePort: this.publication.port,
      adminPort: null,
    };
  }

  /**
   * Bind (or explicitly re-bind) the installation's federation identity domain
   * in IdentityNamespace(0).
   */
  async bindDomain(
    rawDomain: string,
    opts: { forceRebind?: boolean } = {},
  ): Promise<{ domain: string; previousDomain: string | null }> {
    const domain = rawDomain.trim().toLowerCase();
    if (!isValidSomfpDomain(domain)) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        `invalid SOMFP identity domain: '${rawDomain}'`,
        HttpStatus.BAD_REQUEST,
      );
    }
    let serving: Extract<Publication, { phase: 'serving' }>;
    try {
      const next = publicationForDomain(process.env, domain);
      if (next.phase !== 'serving') {
        throw new EdgeConfigError('HTTPS publication was not produced');
      }
      serving = next;
    } catch (error) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        error instanceof Error ? error.message : String(error),
        HttpStatus.BAD_REQUEST,
      );
    }

    const previousDomain = await this.database.db.transaction(async (tx) => {
      await tx.execute(DEPLOYMENT_IDENTITY_LOCK);
      const existing = await tx.query.identityNamespace.findFirst({
        where: eq(identityNamespace.id, 0),
        columns: { id: true, domain: true },
      });

      if (!existing) {
        await tx.insert(identityNamespace).values({
          id: 0,
          domain,
          rootPublicKey: null,
          identityPinnedAt: null,
          signingKeyCreatedAt: 0,
        });
        return null;
      }

      if (existing.domain === domain) {
        return null;
      }

      if (existing.domain !== null && !opts.forceRebind) {
        throw new BusinessException(
          BusinessCode.FORBIDDEN,
          `deployment identity is already bound to '${existing.domain}'; re-binding requires explicit confirmation`,
          HttpStatus.CONFLICT,
        );
      }

      await tx
        .update(identityNamespace)
        .set({ domain })
        .where(eq(identityNamespace.id, 0));

      if (existing.domain !== null) {
        await tx
          .update(account)
          .set({ updatedAt: new Date() })
          .where(eq(account.namespaceId, 0));
        await tx
          .update(identityNamespace)
          .set({
            trustLevel: 'degraded',
            remoteServiceReachable: false,
            degradedAt: new Date(),
            degradationReason: 'local domain changed',
          })
          .where(
            and(
              gt(identityNamespace.id, 0),
              eq(identityNamespace.active, true),
              eq(identityNamespace.trustLevel, 'available'),
            ),
          );
      }
      await this.writePublication(tx, { phase: 'unset' });
      return existing.domain;
    });

    const applied = applyEdge(process.env, serving);
    this.publication = applied.ok ? serving : { phase: 'unset' };
    if (applied.ok) {
      await this.database.db
        .insert(systemSetting)
        .values({
          key: PUBLICATION_SETTING_KEY,
          value: serializePublication(serving),
        })
        .onConflictDoUpdate({
          target: systemSetting.key,
          set: { value: serializePublication(serving) },
        });
    }
    this.state = { bound: true, domain };
    this.initialized = true;
    this.logger.log(
      this.publication.phase === 'serving'
        ? previousDomain
          ? `publication serving ${domain} (was ${previousDomain})`
          : `publication serving ${domain}`
        : `publication unset after binding ${domain}: ${applied.ok ? '' : applied.reason}`,
    );
    return { domain, previousDomain };
  }

  private async writePublication(
    tx: DatabaseService['db'],
    publication: Publication,
  ): Promise<void> {
    await tx
      .insert(systemSetting)
      .values({
        key: PUBLICATION_SETTING_KEY,
        value: serializePublication(publication),
      })
      .onConflictDoUpdate({
        target: systemSetting.key,
        set: { value: serializePublication(publication) },
      });
  }
}
