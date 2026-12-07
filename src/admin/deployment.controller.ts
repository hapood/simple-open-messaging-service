import {
  resolve4,
  resolve6,
  resolveCname,
  resolveSrv,
} from 'node:dns/promises';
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
  PreflightDnsDto,
} from './deployment.dto.js';

const DNS_PREFLIGHT_TIMEOUT_MS = 3000;

async function withDnsTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), DNS_PREFLIGHT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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
    return this.deploymentIdentity.stageDomain(dto.domain, {
      forceRebind: dto.force,
    });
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
    const confirmed = await this.edge.confirm(
      dto.applyId,
      dto.confirmToken,
      async () => {
        await this.keypair.activateConfirmedIdentity();
        await this.settings.onModuleInit();
      },
    );
    return confirmed.config;
  }

  @Post('edge/rollback')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @Roles(AdminRole.SUPER_ADMIN)
  @Audit('deployment.rollback_edge')
  async rollbackEdge() {
    return this.edge.rollback();
  }

  @Post('preflight-dns')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard, AdminRolesGuard)
  @Roles(AdminRole.SUPER_ADMIN)
  async preflightDns(@Body() dto: PreflightDnsDto) {
    const uniqueDomains = Array.from(
      new Set(
        dto.domains
          .map((d) => d.trim().toLowerCase().replace(/\.+$/, ''))
          .filter(Boolean),
      ),
    ).slice(0, 5);

    const normalizedIdentity = dto.identityDomain
      ?.trim()
      .toLowerCase()
      .replace(/\.+$/, '');

    const [domains, srvRecords] = await Promise.all([
      Promise.all(
        uniqueDomains.map(async (domain) => {
          const [a, aaaa, cname] = await Promise.all([
            withDnsTimeout(resolve4(domain), [] as string[]),
            withDnsTimeout(resolve6(domain), [] as string[]),
            withDnsTimeout(resolveCname(domain), [] as string[]),
          ]);
          return { domain, a, aaaa, cname };
        }),
      ),
      normalizedIdentity
        ? withDnsTimeout(
            resolveSrv(`_somfp._tcp.${normalizedIdentity}`),
            [] as Array<{
              name: string;
              port: number;
              priority: number;
              weight: number;
            }>,
          )
        : Promise.resolve(null),
    ]);

    return {
      domains,
      srv:
        normalizedIdentity && srvRecords !== null
          ? {
              query: `_somfp._tcp.${normalizedIdentity}`,
              records: srvRecords.map((r) => ({
                host: r.name.replace(/\.+$/, '').toLowerCase(),
                port: r.port,
                priority: r.priority,
                weight: r.weight,
              })),
            }
          : null,
    };
  }
}
