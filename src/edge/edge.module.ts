import { Module } from '@nestjs/common';
import { DeploymentIdentityModule } from '../deployment-identity/deployment-identity.module.js';
import { CaddyAdminClient } from './caddy-admin.client.js';
import { EdgeService } from './edge.service.js';

@Module({
  imports: [DeploymentIdentityModule],
  providers: [CaddyAdminClient, EdgeService],
  exports: [CaddyAdminClient, EdgeService],
})
export class EdgeModule {}
