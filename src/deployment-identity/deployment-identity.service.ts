import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { DatabaseTransaction } from '../database/database.service.js';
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
import { loadEdgeConfig } from '../edge/edge-config.store.js';
import { edgeOrigins } from '../edge/edge-origins.js';
import { DEPLOYMENT_IDENTITY_SCOPE_KEY } from './deployment-identity-lock.js';
import type { IdentityDraft } from './deployment-identity.types.js';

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

const DEPLOYMENT_IDENTITY_LOCK = sql`SELECT pg_advisory_xact_lock(hashtextextended(${DEPLOYMENT_IDENTITY_SCOPE_KEY}, 0))`;
const IDENTITY_DRAFT_KEY = 'deployment.identity_draft';

/**
 * Single authoritative source for this installation's deployment identity domain
 * (IdentityNamespace(0).domain) and database-backed origin configuration.
 */
@Injectable()
export class DeploymentIdentityService implements OnModuleInit {
  private readonly logger = new Logger(DeploymentIdentityService.name);
  private state: DeploymentIdentityState = { bound: false };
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
      return { domain: row.domain };
    });

    if (loaded.domain) {
      this.state = { bound: true, domain: loaded.domain };
    } else {
      this.state = { bound: false };
    }
    this.initialized = true;
    this.logger.log(
      this.state.bound
        ? `identity bound to ${this.state.domain}`
        : 'identity unbound',
    );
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

  /** Read confirmed edge configuration on demand; pending applies are never advertised. */
  async getOriginInfo(): Promise<DeploymentOriginInfo> {
    if (!this.initialized) await this.initialize();
    const config = await loadEdgeConfig(this.database.db);
    const origins = edgeOrigins(config, this.getDomain());
    return {
      primaryDomain: this.getDomain(),
      ...origins,
      lanDomain: origins.lanOrigin ? config.lanDomain : null,
      adminPort: null,
    };
  }

  /** Stage a domain for the reversible edge phase. It is not yet the federation identity. */
  async stageDomain(
    rawDomain: string,
    opts: { forceRebind?: boolean } = {},
  ): Promise<{ domain: string; previousDomain: string | null }> {
    const domain = this.normalizeDomain(rawDomain);
    await this.initialize();
    if (this.state.bound && this.state.domain !== domain && !opts.forceRebind) {
      throw new BusinessException(
        BusinessCode.FORBIDDEN,
        `deployment identity is already bound to '${this.state.domain}'; re-binding requires explicit confirmation`,
        HttpStatus.CONFLICT,
      );
    }
    const draft: IdentityDraft = {
      id: randomUUID(),
      domain,
      forceRebind: opts.forceRebind === true,
    };
    await this.database.db.transaction(async (tx) => {
      await tx.execute(DEPLOYMENT_IDENTITY_LOCK);
      await tx
        .insert(systemSetting)
        .values({ key: IDENTITY_DRAFT_KEY, value: JSON.stringify(draft) })
        .onConflictDoUpdate({
          target: systemSetting.key,
          set: { value: JSON.stringify(draft), updatedAt: new Date() },
        });
    });
    return {
      domain,
      previousDomain: this.state.bound ? this.state.domain : null,
    };
  }

  async getStagedDomain(): Promise<IdentityDraft | null> {
    const row = await this.database.db.query.systemSetting.findFirst({
      where: eq(systemSetting.key, IDENTITY_DRAFT_KEY),
      columns: { value: true },
    });
    return row ? (JSON.parse(row.value) as IdentityDraft) : null;
  }

  /** Consume only the draft captured by this apply, never a subsequent edit. */
  async discardCapturedDraft(
    tx: DatabaseTransaction,
    draft: IdentityDraft,
  ): Promise<void> {
    await tx.execute(DEPLOYMENT_IDENTITY_LOCK);
    const row = await tx.query.systemSetting.findFirst({
      where: eq(systemSetting.key, IDENTITY_DRAFT_KEY),
      columns: { value: true },
    });
    if (row && (JSON.parse(row.value) as IdentityDraft).id === draft.id) {
      await tx
        .delete(systemSetting)
        .where(eq(systemSetting.key, IDENTITY_DRAFT_KEY));
    }
  }

  /** Publish cached identity only after the caller's complete transaction commits. */
  publishCommittedDomain(domain: string): void {
    this.state = { bound: true, domain };
  }

  /** Hold the identity stable through the edge confirmation transaction. */
  async lockExpectedDomainInTx(
    tx: DatabaseTransaction,
    expectedDomain: string | null,
  ): Promise<void> {
    await tx.execute(DEPLOYMENT_IDENTITY_LOCK);
    const existing = await tx.query.identityNamespace.findFirst({
      where: eq(identityNamespace.id, 0),
      columns: { domain: true },
    });
    if (!existing) {
      throw new BusinessException(
        BusinessCode.IDENTITY_NOT_CONFIGURED,
        'Local identity record is missing; refusing deployment confirmation',
      );
    }
    if (existing.domain !== expectedDomain) {
      throw new BusinessException(
        BusinessCode.FORBIDDEN,
        'Deployment identity changed while this apply was pending',
      );
    }
  }

  async bindCapturedDomainInTx(
    tx: DatabaseTransaction,
    draft: IdentityDraft,
    expectedDomain: string | null,
  ): Promise<void> {
    await this.lockExpectedDomainInTx(tx, expectedDomain);
    await this.bindDomainInTx(tx, this.normalizeDomain(draft.domain), {
      forceRebind: draft.forceRebind,
    });
    await this.discardCapturedDraft(tx, draft);
  }

  /**
   * Bind (or explicitly re-bind) the installation's federation identity domain
   * in IdentityNamespace(0).
   */
  async bindDomain(
    rawDomain: string,
    opts: { forceRebind?: boolean } = {},
  ): Promise<{ domain: string; previousDomain: string | null }> {
    const domain = this.normalizeDomain(rawDomain);
    await this.initialize();
    const result = await this.database.db.transaction((tx) =>
      this.bindDomainInTx(tx, domain, opts),
    );
    this.publishCommittedDomain(domain);
    this.logger.log(`identity bound to ${domain}`);
    return { domain, previousDomain: result.previousDomain };
  }

  private async bindDomainInTx(
    tx: DatabaseTransaction,
    domain: string,
    opts: { forceRebind?: boolean },
  ): Promise<{ previousDomain: string | null; changed: boolean }> {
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
      return { previousDomain: null, changed: true };
    }

    if (existing.domain === domain) {
      return { previousDomain: null, changed: false };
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
    return { previousDomain: existing.domain, changed: true };
  }

  private normalizeDomain(rawDomain: string): string {
    const domain = rawDomain.trim().toLowerCase();
    if (!isValidSomfpDomain(domain) || isIP(domain)) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        `invalid SOMFP identity domain: '${rawDomain}'`,
        HttpStatus.BAD_REQUEST,
      );
    }
    return domain;
  }
}
