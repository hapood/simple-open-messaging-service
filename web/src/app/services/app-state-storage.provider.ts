import { inject, InjectionToken } from '@angular/core';
import type { AppStateKeyValueStorage } from './app-state-storage';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';

export const APP_STATE_STORAGE = new InjectionToken<AppStateKeyValueStorage>(
  'AppStateKeyValueStorage',
  {
    providedIn: 'root',
    factory: () => inject(PLATFORM_PROVIDERS).appStateStorage(),
  },
);
