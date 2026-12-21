import { inject, InjectionToken } from '@angular/core';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';
import type { RealtimeTransportFactory } from './platform/realtime-composition';

export const REALTIME_TRANSPORT_FACTORY =
  new InjectionToken<RealtimeTransportFactory>('RealtimeTransportFactory', {
    providedIn: 'root',
    factory: () => inject(PLATFORM_PROVIDERS).realtimeTransportFactory,
  });
