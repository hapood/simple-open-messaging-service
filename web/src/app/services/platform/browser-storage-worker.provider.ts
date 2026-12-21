import { InjectionToken } from '@angular/core';
import type { StateFeedWorkerFactory } from '../browser-client-storage';

export const STATE_FEED_WORKER_FACTORY =
  new InjectionToken<StateFeedWorkerFactory>('STATE_FEED_WORKER_FACTORY', {
    providedIn: 'root',
    factory: () => () => {
      if (typeof window === 'undefined' || typeof Worker === 'undefined')
        return null;
      return new Worker(new URL('../state-feed-db.worker', import.meta.url), {
        type: 'module',
      });
    },
  });
