import { Injectable, InjectionToken, OnDestroy } from '@angular/core';
import { SessionSupersededError } from './session/session-identity';

/** Full document replacement, not Angular navigation: root data services must be recreated. */
export const RESTART_APP_DOCUMENT = new InjectionToken<() => void>(
  'RESTART_APP_DOCUMENT',
  {
    providedIn: 'root',
    factory: () => () => window.location.reload(),
  },
);

/**
 * The renderer's terminal fence. Sessions are replaceable; the renderer is
 * not. Work cancellation belongs to the session binding owned by
 * {@link SessionLifecycleService}; this class never owns a work signal.
 * Ending is synchronous and irreversible; a stopped renderer becomes usable
 * only through document replacement.
 */
@Injectable({ providedIn: 'root' })
export class AppDataLifetime implements OnDestroy {
  private readonly terminal = new AbortController();
  /** Stable from construction through teardown. */
  readonly signal = this.terminal.signal;
  private restartRequested = false;

  assertActive(): void {
    if (this.signal.aborted) throw new SessionSupersededError();
  }

  /** Synchronous and irreversible; late data work must observe this signal. */
  end(): void {
    this.terminal.abort();
  }

  ngOnDestroy(): void {
    this.end();
  }

  /** Cleanup must complete before this is called. Failure leaves the renderer closed. */
  restart(replaceDocument: () => void): void {
    this.end();
    if (this.restartRequested) return;
    replaceDocument();
    this.restartRequested = true;
  }
}
