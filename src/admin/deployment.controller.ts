import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Public } from '../common/public.decorator.js';
import { AdminRole } from '../database/enums.js';
import { DeploymentIdentityService } from '../deployment-identity/deployment-identity.service.js';
import { EdgeService } from '../edge/edge.service.js';
import { KeypairService } from '../federation/keypair.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { AdminAuthGuard } from './admin-auth.guard.js';
import { Roles } from './admin-roles.decorator.js';
import { AdminRolesGuard } from './admin-roles.guard.js';
import { Audit } from './audit.decorator.js';
import {
  ApplyEdgeConfigDto,
  BindDeploymentIdentityDto,
  ConfirmEdgeApplyDto,
} from './deployment.dto.js';

@Public()
@Controller('admin/deployment')
export class DeploymentController {
  constructor(
    private readonly deploymentIdentity: DeploymentIdentityService,
    private readonly edge: EdgeService,
    private readonly keypair: KeypairService,
    private readonly settings: SettingsService,
  ) {}

  @Post('status')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @Roles(AdminRole.SUPER_ADMIN)
  async status() {
    const [identity, edge] = await Promise.all([
      Promise.resolve(this.deploymentIdentity.getState()),
      this.edge.getStatus(),
    ]);
    const federation = this.keypair.getStatus();
    return {
      identity,
      edge: {
        ...edge,
        pendingApply: edge.pendingApply
          ? {
              applyId: edge.pendingApply.applyId,
              config: edge.pendingApply.config,
              previousConfig: edge.pendingApply.previousConfig,
              createdAt: edge.pendingApply.createdAt,
              deadlineAt: edge.pendingApply.deadlineAt,
            }
          : null,
      },
      federation: {
        available: federation.available,
        unbound: federation.available ? false : federation.unbound,
        domain: federation.available ? this.keypair.getIdentityDomain() : null,
      },
    };
  }

  @Post('identity/bind')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @Roles(AdminRole.SUPER_ADMIN)
  @Audit('deployment.bind_identity')
  async bindIdentity(@Body() dto: BindDeploymentIdentityDto) {
    const result = await this.deploymentIdentity.bindDomain(dto.domain, {
      forceRebind: dto.force,
    });
    await this.keypair.initialize();
    await this.settings.onModuleInit();
    return result;
  }

  @Post('edge/apply')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @Roles(AdminRole.SUPER_ADMIN)
  @Audit('deployment.apply_edge')
  async applyEdge(@Body() dto: ApplyEdgeConfigDto) {
    return this.edge.apply({
      config: {
        mode: dto.config.mode,
        webDomain: dto.config.webDomain ?? null,
        lanDomain: dto.config.lanDomain ?? null,
        httpsPort: dto.config.httpsPort,
        tls: {
          mode: dto.config.tls.mode,
          acmeEmail: dto.config.tls.acmeEmail ?? null,
          dnsProvider: dto.config.tls.dnsProvider ?? null,
        },
        clientCerts: dto.config.clientCerts,
        adminLanOnly: dto.config.adminLanOnly ?? false,
        bootstrapPort: dto.config.bootstrapPort,
        bootstrapAccess: dto.config.bootstrapAccess,
      },
      dnsCredentials: dto.dnsCredentials ?? null,
    });
  }

  /**
   * Public one-time confirmation endpoint authenticated solely by the
   * short-lived (120s) single-use confirmToken generated during apply.
   */
  @Post('edge/confirm')
  @HttpCode(200)
  async confirmEdge(@Body() dto: ConfirmEdgeApplyDto) {
    return this.edge.confirm(dto.applyId, dto.confirmToken);
  }

  @Post('edge/rollback')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @Roles(AdminRole.SUPER_ADMIN)
  @Audit('deployment.rollback_edge')
  async rollbackEdge() {
    return this.edge.rollback();
  }
}
