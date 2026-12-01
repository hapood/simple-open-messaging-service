import { Global, Module } from '@nestjs/common';
import { DeploymentIdentityService } from './deployment-identity.service.js';

@Global()
@Module({
  providers: [DeploymentIdentityService],
  exports: [DeploymentIdentityService],
})
export class DeploymentIdentityModule {}
