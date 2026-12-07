import { Injectable } from '@nestjs/common';
import { CLIENT_API_VERSION } from '../common/client-api-version.js';
import { SERVER_VERSION } from '../common/version.js';
import { PUBLIC_CONFIG } from '../config/public-config.js';
import { DeploymentIdentityService } from '../deployment-identity/deployment-identity.service.js';
import { ClientCompatDto } from './client-compat.dto.js';
import { SettingsService } from '../settings/settings.service.js';

/** Public client bootstrap data, available before the user has a session. */
@Injectable()
export class ClientCompatService {
  constructor(
    private readonly settings: SettingsService,
    private readonly deploymentIdentity: DeploymentIdentityService,
  ) {}

  async compat(): Promise<ClientCompatDto> {
    const { primaryOrigin, lanOrigin } =
      await this.deploymentIdentity.getOriginInfo();
    const fb = this.settings.getFirebaseConfig();
    const dto: ClientCompatDto = {
      apiVersion: CLIENT_API_VERSION,
      serverVersion: SERVER_VERSION,
      ...PUBLIC_CONFIG,
      firebaseConfig: fb
        ? {
            configured: true,
            apiKey: fb.apiKey,
            projectId: fb.projectId,
            appId: fb.appId,
            gcmSenderId: fb.gcmSenderId,
          }
        : { configured: false },
    };
    if (primaryOrigin) dto.primaryOrigin = primaryOrigin;
    if (lanOrigin) dto.lanOrigin = lanOrigin;
    return dto;
  }
}
