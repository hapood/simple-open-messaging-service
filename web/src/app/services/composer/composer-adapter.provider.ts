import { inject, InjectionToken, type FactoryProvider } from '@angular/core';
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

/** Each pane receives a new platform instance; global event consumers remain shared. */
export function providePaneComposer(): FactoryProvider {
  return {
    provide: COMPOSER_ADAPTER,
    useFactory: () => inject(PLATFORM_PROVIDERS).createPaneComposer(),
  };
}
