import { effect, inject, Injectable } from '@angular/core';
import { ConversationListService } from './conversation-list.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { UserService } from './user.service';
import { PLATFORM } from './platform-bridge';

/** Wake Rust after durable unread projections change; Rust owns the total and Dock publication. */
@Injectable({ providedIn: 'root' })
export class DesktopBadgeService {
  constructor() {
    const platform = inject(PLATFORM);
    if (platform.kind !== 'desktop') return;
    const conversations = inject(ConversationListService);
    const user = inject(UserService);
    const lifecycle = inject(SessionLifecycleService);
    effect(() => {
      // Depend on projection changes, not on notification preferences or window focus.
      conversations.items();
      const userId = user.sessionUserId();
      const scope = lifecycle.capture();
      if (!userId || !scope.sessionId || !lifecycle.isCurrent(scope)) return;
      void platform.notificationHost.refreshBadge(scope.sessionId, userId).catch((error) => {
        if (lifecycle.isCurrent(scope))
          console.warn('[notification] Dock badge refresh failed', error);
      });
    });
  }
}
