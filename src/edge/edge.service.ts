import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { DatabaseService } from '../database/database.service.js';
import { DeploymentIdentityService } from '../deployment-identity/deployment-identity.service.js';
import { CaddyAdminClient } from './caddy-admin.client.js';
import { renderEdgeCaddyfile } from './edge-caddyfile.renderer.js';
import {
  clearPendingEdgeApply,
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

  constructor(
    private readonly database: DatabaseService,
    private readonly deploymentIdentity: DeploymentIdentityService,
    private readonly caddyAdmin: CaddyAdminClient,
  ) {}

  async onModuleInit(): Promise<void> {
    const pending = await loadPendingEdgeApply(this.database.db);
    if (pending) {
      this.logger.warn(
        `Found unconfirmed edge apply '${pending.applyId}' on startup; reverting to previous configuration`,
      );
      await saveEdgeConfig(this.database.db, pending.previousConfig);
      await clearPendingEdgeApply(this.database.db);
    }

    const reachable = await this.caddyAdmin.isReachable();
    if (!reachable) {
      this.logger.log(
        `Caddy admin socket (${this.caddyAdmin.getSocketPath()}) is not reachable; skipping initial edge push`,
      );
      return;
    }

    try {
      const config = await loadEdgeConfig(this.database.db);
      await this.pushConfigToCaddy(config);
      this.logger.log(`Pushed edge configuration (mode=${config.mode}) to Caddy`);
    } catch (error) {
      this.logger.warn(
        `Failed to push initial edge configuration to Caddy: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  onModuleDestroy(): void {
    this.clearRollbackTimer();
  }

  async getStatus(): Promise<EdgeStatusSnapshot> {
    const [config, lastKnownGood, pendingApply, dnsCredentials, caddyReachable] =
      await Promise.all([
        loadEdgeConfig(this.database.db),
        loadLastKnownGoodEdgeConfig(this.database.db),
        loadPendingEdgeApply(this.database.db),
        getEdgeDnsCredentialsSummary(this.database.db),
        this.caddyAdmin.isReachable(),
      ]);
    return {
      config,
      lastKnownGood,
      pendingApply,
      dnsCredentials,
      caddyReachable,
    };
  }

  async apply(input: ApplyEdgeInput): Promise<EdgeApplyResult> {
    const identityDomain = await this.deploymentIdentity.getDomain();
    const nextConfig: EdgeConfig = {
      ...input.config,
      updatedAt: new Date().toISOString(),
    };

    const validationError = validateEdgeConfig(nextConfig, identityDomain);
    if (validationError) {
      throw new BusinessException(BusinessCode.VALIDATION_FAILED, validationError);
    }

    const existingDnsCredentials = await loadEdgeDnsCredentials(this.database.db);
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
      });
    } catch (error) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        error instanceof Error ? error.message : String(error),
      );
    }

    const reachable = await this.caddyAdmin.isReachable();
    if (reachable) {
      const adaptResult = await this.caddyAdmin.adaptCaddyfile(caddyfile);
      if (!adaptResult.ok) {
        throw new BusinessException(
          BusinessCode.VALIDATION_FAILED,
          `Caddy configuration validation failed: ${adaptResult.error}`,
        );
      }
    }

    if (input.dnsCredentials && effectiveDnsCredentials) {
      await saveEdgeDnsCredentials(
        this.database.db,
        effectiveDnsCredentials.provider,
        effectiveDnsCredentials.values,
      );
    }

    const previousConfig = await loadEdgeConfig(this.database.db);
    await saveLastKnownGoodEdgeConfig(this.database.db, previousConfig);

    if (reachable) {
      await this.caddyAdmin.loadCaddyfile(caddyfile);
    }

    const timeoutMs = input.confirmTimeoutMs ?? DEFAULT_EDGE_CONFIRM_TIMEOUT_MS;
    const now = Date.now();
    const confirmToken = randomBytes(24).toString('base64url');
    const confirmTokenHash = hashConfirmToken(confirmToken);
    const pending: EdgePendingApply = {
      applyId: randomUUID(),
      confirmTokenHash,
      config: nextConfig,
      previousConfig,
      createdAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + timeoutMs).toISOString(),
    };
    await savePendingEdgeApply(this.database.db, pending);
    this.scheduleAutoRollback(pending.applyId, timeoutMs);

    return {
      applyId: pending.applyId,
      confirmToken,
      config: pending.config,
      previousConfig: pending.previousConfig,
      createdAt: pending.createdAt,
      deadlineAt: pending.deadlineAt,
    };
  }

  async confirm(applyId: string, confirmToken: string): Promise<EdgeConfig> {
    const pending = await loadPendingEdgeApply(this.database.db);
    if (
      !pending ||
      pending.applyId !== applyId ||
      !verifyConfirmToken(confirmToken, pending.confirmTokenHash)
    ) {
      throw new BusinessException(
        BusinessCode.VALIDATION_FAILED,
        'No matching pending edge configuration apply to confirm',
      );
    }

    this.clearRollbackTimer();
    await saveEdgeConfig(this.database.db, pending.config);
    await saveLastKnownGoodEdgeConfig(this.database.db, pending.config);
    await clearPendingEdgeApply(this.database.db);
    this.logger.log(
      `Confirmed edge configuration apply '${applyId}' (mode=${pending.config.mode})`,
    );
    return pending.config;
  }

  async rollback(): Promise<EdgeConfig> {
    this.clearRollbackTimer();
    const pending = await loadPendingEdgeApply(this.database.db);
    const lastKnownGood = await loadLastKnownGoodEdgeConfig(this.database.db);
    const target =
      pending?.previousConfig ?? lastKnownGood ?? createDefaultEdgeConfig();

    await saveEdgeConfig(this.database.db, target);
    await clearPendingEdgeApply(this.database.db);

    if (await this.caddyAdmin.isReachable()) {
      await this.pushConfigToCaddy(target);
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
      const pending = await loadPendingEdgeApply(this.database.db);
      if (!pending || pending.applyId !== applyId) return;
      this.logger.warn(
        `Edge configuration apply '${applyId}' was not confirmed in time; auto-rolling back`,
      );
      await this.rollback();
    } catch (error) {
      this.logger.error(
        `Auto-rollback for edge apply '${applyId}' failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private clearRollbackTimer(): void {
    if (this.rollbackTimer) {
      clearTimeout(this.rollbackTimer);
      this.rollbackTimer = null;
    }
  }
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
