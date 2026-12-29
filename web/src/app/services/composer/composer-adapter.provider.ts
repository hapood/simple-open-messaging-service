import { inject, InjectionToken } from '@angular/core';
import { PLATFORM_PROVIDERS } from '../platform/platform-providers';
import type { PlatformComposer } from './composer-session.contract';

/** Domain composer session capability resolved exclusively through the shared platform assembly. */
export const COMPOSER_ADAPTER = new InjectionToken<PlatformComposer>(
  'ComposerAdapter',
  {
    providedIn: 'root',
    factory: () => inject(PLATFORM_PROVIDERS).composerAdapter(),
  },
);
