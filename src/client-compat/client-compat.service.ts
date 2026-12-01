import { Injectable, Optional } from '@nestjs/common';
import { CLIENT_API_VERSION } from '../common/client-api-version.js';
import { SERVER_VERSION } from '../common/version.js';
import { deriveOrigin } from '../common/origin.js';
import { PUBLIC_CONFIG } from '../config/public-config.js';
import { DeploymentIdentityService } from '../deployment-identity/deployment-identity.service.js';
import { ClientCompatDto } from './client-compat.dto.js';
import { SettingsService } from '../settings/settings.service.js';

/** Public client bootstrap data, available before the user has a session. */
@Injectable()
export class ClientCompatService {
  constructor(
    private readonly settings: SettingsService,
    @Optional()
    private readonly deploymentIdentity?: DeploymentIdentityService,
  ) {}

  async compat(): Promise<ClientCompatDto> {
    let primaryOrigin: string | undefined;
    let lanOrigin: string | undefined;
    if (this.deploymentIdentity) {
      const origins = await this.deploymentIdentity.getOriginInfo();
      primaryOrigin = origins.primaryOrigin ?? undefined;
      lanOrigin = origins.lanOrigin ?? undefined;
    } else {
      const identityDomain = this.settings.somsDomain;
      const primaryDomain =
        process.env.SOMS_WEB_DOMAIN?.trim() || identityDomain;
      const lanDomain = process.env.SOMS_LAN_DOMAIN?.trim();
      if (primaryDomain) primaryOrigin = deriveOrigin(primaryDomain);
      if (lanDomain) lanOrigin = deriveOrigin(lanDomain);
    }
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
