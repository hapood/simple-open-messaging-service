import { InjectionToken, inject } from '@angular/core';
import type { BrowserSessionService } from './platform/browser-session.service';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';

export { BrowserSessionService } from './platform/browser-session.service';

/** Native session ownership stays in Rust; never construct a browser authority there. */
export const BROWSER_SESSION = new InjectionToken<BrowserSessionService | null>(
  'BROWSER_SESSION',
  {
    providedIn: 'root',
    factory: () => inject(PLATFORM_PROVIDERS).browserSession(),
  },
);
