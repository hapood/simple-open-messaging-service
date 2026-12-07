import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { readStartupConfig } from '../common/startup-config.js';
import { DatabaseService } from '../database/database.service.js';
import { DeploymentIdentityService } from '../deployment-identity/deployment-identity.service.js';
import { CaddyAdminClient } from './caddy-admin.client.js';
import { fatalEdgeFailure } from './edge-fatal.js';
import { renderEdgeCaddyfile } from './edge-caddyfile.renderer.js';
import {
  clearPendingEdgeApply,
  clearPendingEdgeDnsCredentials,
  loadPendingEdgeDnsCredentials,
  savePendingEdgeDnsCredentials,
  getEdgeDnsCredentialsSummary,
  loadEdgeConfig,
  loadEdgeDnsCredentials,
  loadLastKnownGoodEdgeConfig,
  loadPendingEdgeApply,
  saveEdgeConfig,
  saveEdgeDnsCredentials,
  saveLastKnownGoodEdgeConfig,
  savePendingEdgeApply,
} from './edge-config.store.js';
import {
  createDefaultEdgeConfig,
  type EdgeApplyResult,
  type EdgeConfig,
  type EdgeDnsCredentialsSummary,
  type EdgeDnsProvider,
  type EdgePendingApply,
  validateEdgeConfig,
} from './edge-config.types.js';

export const DEFAULT_EDGE_CONFIRM_TIMEOUT_MS = 120_000;

export interface EdgeStatusSnapshot {
  config: EdgeConfig;
  lastKnownGood: EdgeConfig | null;
  pendingApply: EdgePendingApply | null;
  dnsCredentials: EdgeDnsCredentialsSummary;
  caddyReachable: boolean;
}

export interface ApplyEdgeInput {
  config: Omit<EdgeConfig, 'updatedAt'>;
  // Omitted, null, and blank values preserve existing encrypted credentials.
  dnsCredentials?: {
    provider: EdgeDnsProvider;
    values: Record<string, string>;
  } | null;
  confirmTimeoutMs?: number;
}

@Injectable()
export class EdgeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EdgeService.name);
  private rollbackTimer: NodeJS.Timeout | null = null;
  private operation: Promise<unknown> = Promise.resolve();

  // A Caddy instance has one application owner. Serialize its external effects,
  // including timer recovery, rather than letting older loads finish last.
  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.operation.then(run);
    this.operation = result.catch(() => undefined);
    return result;
  }

  constructor(
    private readonly database: DatabaseService,
    private readonly deploymentIdentity: DeploymentIdentityService,
    private readonly caddyAdmin: CaddyAdminClient,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      // Standalone hosts may have an independently managed proxy. The bundled
      // container always requires its Caddy owner before serving traffic.
      if (readStartupConfig().runtime === 'docker') {
        await this.caddyAdmin.waitUntilReady();
      }
      await this.initializeEdge();
    } catch {
      fatalEdgeFailure();
    }
  }

  private async initializeEdge(): Promise<void> {
    const pending = await loadPendingEdgeApply(this.database.db);
    if (pending) {
      this.logger.warn(
        `Found unconfirmed edge apply '${pending.applyId}' on startup; reverting to previous configuration`,
      );
      await this.rollback();
      return;
    }

    const reachable = await this.caddyAdmin.isReachable();
    if (!reachable) {
      if (readStartupConfig().runtime === 'docker') fatalEdgeFailure();
      this.logger.log(
        `Caddy admin socket (${this.caddyAdmin.getSocketPath()}) is not reachable; skipping initial edge push`,
      );
      return;
    }

    try {
      const config = await loadEdgeConfig(this.database.db);
      await this.pushConfigToCaddy(config);
      this.logger.log(
        `Pushed edge configuration (mode=${config.mode}) to Caddy`,
      );
    } catch {
      fatalEdgeFailure();
    }
  }

  onModuleDestroy(): void {
    this.clearRollbackTimer();
  }

  async getStatus(): Promise<EdgeStatusSnapshot> {
    const [
      config,
      lastKnownGood,
      pendingApply,
      dnsCredentials,
      caddyReachable,
    ] = await Promise.all([
      loadEdgeConfig(this.database.db),
      loadLastKnownGoodEdgeConfig(this.database.db),
      loadPendingEdgeApply(this.database.db),
      getEdgeDnsCredentialsSummary(this.database.db),
      this.caddyAdmin.isReachable(),
    ]);
    if (!caddyReachable && readStartupConfig().runtime === 'docker')
      fatalEdgeFailure();
    return {
      config,
      lastKnownGood,
      pendingApply,
      dnsCredentials,
      caddyReachable,
    };
  }

  apply(input: ApplyEdgeInput): Promise<EdgeApplyResult> {
    return this.exclusive(() => this.applyExclusive(input));
  }

  private async applyExclusive(
    input: ApplyEdgeInput,
  ): Promise<EdgeApplyResult> {
    if (await loadPendingEdgeApply(this.database.db)) {
      throw new BusinessException(
        BusinessCode.FORBIDDEN,
        'An edge apply is already pending; confirm or roll it back first',
      );
    }
    const previousIdentityDomain = await this.deploymentIdentity.getDomain();
    const identityDraft = await this.deploymentIdentity.getStagedDomain();
    const identityDomain = identityDraft?.domain ?? previousIdentityDomain;
    const nextConfig: EdgeConfig = {
      ...input.config,
      updatedAt: Date.now(),
    };

    const validationError = validateEdgeConfig(nextConfig, identityDomain);
    if (validationError) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        validationError,
      );
    }

    const existingDnsCredentials = await loadEdgeDnsCredentials(
      this.database.db,
    );
    let effectiveDnsCredentials = existingDnsCredentials;
    if (input.dnsCredentials) {
      const mergedValues: Record<string, string> =
        existingDnsCredentials &&
        existingDnsCredentials.provider === input.dnsCredentials.provider
          ? { ...existingDnsCredentials.values }
          : {};
      for (const [k, v] of Object.entries(input.dnsCredentials.values)) {
        const trimmed = v.trim();
        if (trimmed) mergedValues[k] = trimmed;
      }
      effectiveDnsCredentials = {
        provider: input.dnsCredentials.provider,
        values: mergedValues,
      };
    }

    let caddyfile: string;
    try {
      caddyfile = renderEdgeCaddyfile({
        config: nextConfig,
        identityDomain,
        dnsCredentials: effectiveDnsCredentials,
        adminSocketPath: this.caddyAdmin.getSocketPath(),
        backendUpstream: resolveBackendUpstream(),
      });
    } catch (error) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        error instanceof Error ? error.message : String(error),
      );
    }

    {
      const adaptResult = await this.caddyAdmin
        .adaptCaddyfile(caddyfile)
        .catch(() => fatalEdgeFailure());
      if (!adaptResult.ok) {
        throw new BusinessException(
          BusinessCode.VALIDATION_FAILED,
          'Caddy configuration validation failed',
        );
      }
    }

    const previousConfig = await loadEdgeConfig(this.database.db);

    const timeoutMs = input.confirmTimeoutMs ?? DEFAULT_EDGE_CONFIRM_TIMEOUT_MS;
    const now = Date.now();
    const confirmToken = randomBytes(24).toString('base64url');
    const confirmTokenHash = hashConfirmToken(confirmToken);
    const pending: EdgePendingApply = {
      applyId: randomUUID(),
      confirmTokenHash,
      phase: 'loading',
      identityDraft,
      previousIdentityDomain,
      config: nextConfig,
      previousConfig,
      createdAt: now,
      deadlineAt: now + timeoutMs,
    };
    // Persist recovery before the first external mutation, including ambiguous
    // timeouts where Caddy accepted the load but the response was lost.
    await this.database.db.transaction(async (tx) => {
      await savePendingEdgeDnsCredentials(
        tx,
        pending.applyId,
        effectiveDnsCredentials,
      );
      await savePendingEdgeApply(tx, pending);
    });
    this.scheduleAutoRollback(pending.applyId, timeoutMs);
    try {
      await this.caddyAdmin.loadCaddyfile(caddyfile);
      pending.phase = 'awaiting-confirmation';
      await savePendingEdgeApply(this.database.db, pending);
    } catch {
      this.clearRollbackTimer();
      fatalEdgeFailure();
    }

    return {
      applyId: pending.applyId,
      confirmToken,
      config: pending.config,
      previousConfig: pending.previousConfig,
      createdAt: pending.createdAt,
      deadlineAt: pending.deadlineAt,
    };
  }

  confirm(
    applyId: string,
    confirmToken: string,
    activateIdentity?: () => Promise<void>,
  ): Promise<{
    config: EdgeConfig;
    previousConfig: EdgeConfig;
    identityCommitted: boolean;
  }> {
    return this.exclusive(async () => {
      const confirmed = await this.confirmExclusive(applyId, confirmToken);
      if (confirmed.identityCommitted && activateIdentity) {
        try {
          await activateIdentity();
        } catch {
          // Committed identity, edge and credentials stay together. Restart to
          // reload them; never restore just one component after commit.
          fatalEdgeFailure();
        }
      }
      return confirmed;
    });
  }

  private async confirmExclusive(
    applyId: string,
    confirmToken: string,
  ): Promise<{
    config: EdgeConfig;
    previousConfig: EdgeConfig;
    identityCommitted: boolean;
  }> {
    const pending = await loadPendingEdgeApply(this.database.db);
    if (
      !pending ||
      pending.applyId !== applyId ||
      pending.phase !== 'awaiting-confirmation' ||
      !verifyConfirmToken(confirmToken, pending.confirmTokenHash)
    ) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'No matching pending edge configuration apply to confirm',
      );
    }

    // The timer drives recovery, not authorization: a delayed callback must
    // never extend the lifetime of the public confirmation token.
    const deadline = pending.deadlineAt;
    if (!Number.isFinite(deadline) || Date.now() >= deadline) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'Edge configuration confirmation has expired',
      );
    }

    await this.database.db.transaction(async (tx) => {
      await this.deploymentIdentity.lockExpectedDomainInTx(
        tx,
        pending.previousIdentityDomain,
      );
      // Acquiring the identity lock may outlive the public token's deadline.
      if (Date.now() >= deadline) {
        throw new BusinessException(
          BusinessCode.VALIDATION_FAILED,
          'Edge configuration confirmation has expired',
        );
      }
      if (pending.identityDraft) {
        await this.deploymentIdentity.bindCapturedDomainInTx(
          tx,
          pending.identityDraft,
          pending.previousIdentityDomain,
        );
      }
      const credentials = await loadPendingEdgeDnsCredentials(tx, applyId);
      if (credentials)
        await saveEdgeDnsCredentials(
          tx,
          credentials.provider,
          credentials.values,
        );
      await saveEdgeConfig(tx, pending.config);
      await saveLastKnownGoodEdgeConfig(tx, pending.config);
      await clearPendingEdgeDnsCredentials(tx, applyId);
      await clearPendingEdgeApply(tx);
      // Credential/config writes can also wait on database locks. Reject before
      // committing if that wait exhausted the token, rolling back every write.
      if (Date.now() >= deadline) {
        throw new BusinessException(
          BusinessCode.VALIDATION_FAILED,
          'Edge configuration confirmation has expired',
        );
      }
    });
    if (pending.identityDraft)
      this.deploymentIdentity.publishCommittedDomain(
        pending.identityDraft.domain,
      );
    this.clearRollbackTimer();
    this.logger.log(
      `Confirmed edge configuration apply '${applyId}' (mode=${pending.config.mode})`,
    );
    return {
      config: pending.config,
      previousConfig: pending.previousConfig,
      identityCommitted: pending.identityDraft !== null,
    };
  }

  rollback(): Promise<EdgeConfig> {
    return this.exclusive(() => this.rollbackExclusive());
  }

  private async rollbackExclusive(): Promise<EdgeConfig> {
    this.clearRollbackTimer();
    const pending = await loadPendingEdgeApply(this.database.db);
    const lastKnownGood = await loadLastKnownGoodEdgeConfig(this.database.db);
    const target =
      pending?.previousConfig ?? lastKnownGood ?? createDefaultEdgeConfig();

    try {
      if (pending) {
        await savePendingEdgeApply(this.database.db, {
          ...pending,
          phase: 'rolling-back',
        });
      }
      if (!(await this.caddyAdmin.isReachable()))
        throw new Error('Caddy is unavailable; rollback remains pending');
      await this.pushConfigToCaddy(target);
      await this.database.db.transaction(async (tx) => {
        await saveEdgeConfig(tx, target);
        if (pending) await clearPendingEdgeDnsCredentials(tx, pending.applyId);
        if (pending?.identityDraft)
          await this.deploymentIdentity.discardCapturedDraft(
            tx,
            pending.identityDraft,
          );
        await clearPendingEdgeApply(tx);
      });
    } catch {
      fatalEdgeFailure();
    }
    this.logger.warn(`Rolled back edge configuration to mode=${target.mode}`);
    return target;
  }

  private async pushConfigToCaddy(config: EdgeConfig): Promise<void> {
    const [identityDomain, dnsCredentials] = await Promise.all([
      this.deploymentIdentity.getDomain(),
      loadEdgeDnsCredentials(this.database.db),
    ]);
    const caddyfile = renderEdgeCaddyfile({
      config,
      identityDomain,
      dnsCredentials,
      adminSocketPath: this.caddyAdmin.getSocketPath(),
      backendUpstream: resolveBackendUpstream(),
    });
    await this.caddyAdmin.loadCaddyfile(caddyfile);
  }

  private scheduleAutoRollback(applyId: string, timeoutMs: number): void {
    this.clearRollbackTimer();
    this.rollbackTimer = setTimeout(() => {
      this.rollbackTimer = null;
      void this.handleAutoRollback(applyId);
    }, timeoutMs);
    this.rollbackTimer.unref?.();
  }

  private async handleAutoRollback(applyId: string): Promise<void> {
    try {
      await this.exclusive(async () => {
        const pending = await loadPendingEdgeApply(this.database.db);
        if (!pending || pending.applyId !== applyId) return;
        this.logger.warn(`Recovering unconfirmed edge apply '${applyId}'`);
        await this.rollbackExclusive();
      });
    } catch {
      fatalEdgeFailure();
    }
  }

  private clearRollbackTimer(): void {
    if (this.rollbackTimer) {
      clearTimeout(this.rollbackTimer);
      this.rollbackTimer = null;
    }
  }
}

function resolveBackendUpstream(): string {
  const { listener } = readStartupConfig();
  if (listener.socketPath !== null) return `unix/${listener.socketPath}`;
  const scheme = listener.tlsCert !== null ? 'https://' : '';
  return `${scheme}127.0.0.1:${listener.port}`;
}

function hashConfirmToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function verifyConfirmToken(token: string, expectedHash: string): boolean {
  if (!token || !expectedHash) return false;
  const actual = Buffer.from(hashConfirmToken(token), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
