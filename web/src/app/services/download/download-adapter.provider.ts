import { inject, InjectionToken } from '@angular/core';
import { PLATFORM_PROVIDERS } from '../platform/platform-providers';
import type { DownloadAdapter } from './download.contract';

/** Domain contract resolved only through the shared platform assembly. */
export const DOWNLOAD_ADAPTER = new InjectionToken<DownloadAdapter>(
  'DownloadAdapter',
  {
    providedIn: 'root',
    factory: () => inject(PLATFORM_PROVIDERS).downloadAdapter(),
  },
);
