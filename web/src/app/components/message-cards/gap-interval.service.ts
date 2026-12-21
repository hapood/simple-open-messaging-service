import { inject, Injectable } from '@angular/core';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { injectPlatform } from '../../services/platform-bridge';
import type { GapInterval } from '../../services/history-interval';

/** Component-owned interval connection, independent of page sources and global SSE. */
@Injectable({ providedIn: 'root' })
export class GapIntervalService {
  private readonly sessions = inject(SessionLifecycleService);
  private readonly session = inject(SessionStateService);
  private readonly platform = injectPlatform();

  observe(bounds: GapInterval, binding: AbortSignal) {
    const scope = this.sessions.capture();
    this.sessions.assertCurrent(scope);
    const signal = AbortSignal.any([binding, scope.signal]);
    const userId = this.session.account()?.userId;
    if (!userId)
      throw new Error('History interval requires an admitted account');
    return this.platform.historyInterval.observe(bounds, signal, userId);
  }
}
