import { inject, InjectionToken } from '@angular/core';
import { PLATFORM } from '../platform-bridge';
import type { ApplicationHost } from '../platform/application';

/** Application-command injection delegates to PLATFORM, not another host selector.
 * Resolve the required capability per operation so the PLATFORM live proxy remains live. */
export const APPLICATION_HOST = new InjectionToken<ApplicationHost>(
  'ApplicationHost',
  {
    providedIn: 'root',
    factory: () => {
      const platform = inject(PLATFORM);
      return { background: () => platform.application.background() };
    },
  },
);
