import { Injectable, computed, signal } from '@angular/core';
import { parseSessionAccount, type SessionAccount } from './session/session-store';

/** Public presence flag only; the actual browser credential remains httpOnly. */
const SESSION_PRESENCE_COOKIE = 'logged_in';

/** Credential-free admitted session. The host session owner alone publishes admission. */
@Injectable({ providedIn: 'root' })
export class SessionStateService {
  private readonly admitted = signal<Readonly<{ account: SessionAccount }> | null>(null);
  readonly session = this.admitted.asReadonly();
  readonly account = computed(() => this.session()?.account);
  readonly loggedIn = computed(() => this.session() !== null);

  admit(account: SessionAccount): void {
    this.admitted.set(Object.freeze({ account: parseSessionAccount(account) }));
  }

  clear(): void {
    this.admitted.set(null);
  }

  isLoggedIn(): boolean {
    return this.loggedIn();
  }

  /** Credential hint only. A durable logout record can still prohibit restoration. */
  hasBrowserSessionHint(): boolean {
    return typeof document !== 'undefined' && document.cookie.split(';').some(
      (cookie) => cookie.trim().startsWith(`${SESSION_PRESENCE_COOKIE}=`),
    );
  }

  clearPresenceCookie(): void {
    if (typeof document !== 'undefined')
      document.cookie = `${SESSION_PRESENCE_COOKIE}=; Max-Age=0; Path=/; SameSite=Strict`;
  }
}
