import { injectPlatform } from './platform-bridge';
import { Injectable, inject } from '@angular/core';
import { Observable, defer, tap } from 'rxjs';
import { BrowserFeedBridge } from './browser-feed-bridge.service';
import {
  SessionLifecycleService,
  type SessionWorkScope,
} from './session-lifecycle.service';

/** One Home admission for the captured login. Unready is not business root. */
@Injectable({ providedIn: 'root' })
export class HomeLifetime {
  private readonly platform = injectPlatform();
  private readonly sessions = inject(SessionLifecycleService);
  private readonly feed = inject(BrowserFeedBridge);
  private admission: SessionWorkScope | null = null;
  private ready = false;

  isReady(): boolean {
    return this.ready && this.admission !== null && !this.admission.signal.aborted;
  }

  /** Admit this login's Home. Readiness follows notification initialization. */
  admit(): Observable<void> {
    return defer(() => {
      const scope = this.sessions.capture();
      if (!scope.sessionId) throw new Error('Home requires a login session');
      this.admission = scope;
      this.ready = false;
      const abort = () => {
        if (this.admission !== scope) return;
        void this.release().catch(error =>
          console.error('[notification] Home release failed', error));
      };
      scope.signal.addEventListener('abort', abort, { once: true });
      return this.feed.initializeHome().pipe(
        tap(() => {
          this.sessions.assertCurrent(scope);
          if (this.admission === scope && !scope.signal.aborted) this.ready = true;
        }),
      );
    });
  }

  /** End this admission. A successor Home is not cleared. */
  release(): Promise<void> {
    const scope = this.admission;
    this.admission = null;
    this.ready = false;
    if (!scope?.sessionId || this.platform.kind === 'browser') return Promise.resolve();
    return this.platform.notificationHost.homeReleased(scope.sessionId);
  }
}
