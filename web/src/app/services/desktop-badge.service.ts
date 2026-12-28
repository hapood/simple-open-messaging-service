import { effect, inject, Injectable } from '@angular/core';
import { ConversationService } from './conversation.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { PLATFORM } from './platform-bridge';

/** Wake Rust after durable unread projections change; Rust owns the total and Dock publication. */
@Injectable({ providedIn: 'root' })
export class DesktopBadgeService {
  constructor() {
    const platform = inject(PLATFORM);
    if (platform.kind !== 'desktop') return;
    const conversations = inject(ConversationService);
    const lifecycle = inject(SessionLifecycleService);
    effect(() => {
      // Depend on projection changes, not on notification preferences or window focus.
      conversations.items();
      const scope = lifecycle.capture();
      if (!scope.sessionId || !lifecycle.isCurrent(scope)) return;
      void platform.notificationHost.refreshBadge(scope.sessionId).catch((error) => {
        if (lifecycle.isCurrent(scope))
          console.warn('[notification] Dock badge refresh failed', error);
      });
    });
  }
}
