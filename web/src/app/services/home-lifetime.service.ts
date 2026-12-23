import { Injectable, inject } from '@angular/core';
import { Observable, defer, from, tap } from 'rxjs';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';
import {
  SessionLifecycleService,
  type SessionWorkScope,
} from './session-lifecycle.service';

/** One Home admission for the captured login. Unready is not business root. */
@Injectable({ providedIn: 'root' })
export class HomeLifetime {
  private readonly sessions = inject(SessionLifecycleService);
  private readonly notifications = inject(PLATFORM_PROVIDERS).homeNotifications();
  private admission: SessionWorkScope | null = null;
  private ready = false;

  isReady(): boolean {
    return this.ready && this.admission !== null && !this.admission.signal.aborted;
  }

  admit(): Observable<void> {
    return defer(() => {
      const scope = this.sessions.capture();
      if (!scope.sessionId) throw new Error('Home requires a login session');
      this.sessions.assertCurrent(scope);
      this.admission?.signal.removeEventListener('abort', this.abort);
      this.admission = scope;
      this.ready = false;
      scope.signal.addEventListener('abort', this.abort, { once: true });
      return from(this.notifications.homeReady(scope.sessionId)).pipe(
        tap(() => {
          this.sessions.assertCurrent(scope);
          if (this.admission === scope) this.ready = true;
        }),
      );
    });
  }

  private readonly abort = () => {
    void this.release().catch(error =>
      console.error('[notification] Home release failed', error));
  };

  release(): Promise<void> {
    const scope = this.admission;
    this.admission = null;
    this.ready = false;
    scope?.signal.removeEventListener('abort', this.abort);
    if (!scope?.sessionId) return Promise.resolve();
    return this.notifications.homeReleased(scope.sessionId);
  }
}
