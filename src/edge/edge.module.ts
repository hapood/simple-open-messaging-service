import { Module } from '@nestjs/common';
import { DeploymentIdentityModule } from '../deployment-identity/deployment-identity.module.js';
import {
  CaddyAdminClient,
  DEFAULT_CADDY_ADMIN_SOCKET,
} from './caddy-admin.client.js';
import { EdgeService } from './edge.service.js';

@Module({
  imports: [DeploymentIdentityModule],
  providers: [
    {
      provide: CaddyAdminClient,
      useFactory: () => new CaddyAdminClient(DEFAULT_CADDY_ADMIN_SOCKET),
    },
    EdgeService,
  ],
  exports: [CaddyAdminClient, EdgeService],
})
export class EdgeModule {}
