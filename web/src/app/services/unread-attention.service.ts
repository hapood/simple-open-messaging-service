import {
  Injectable,
  DestroyRef,
  computed,
  effect,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ChatboxActivationService } from './chatbox-activation.service';
import { ConversationService } from './conversation.service';
import { PLATFORM } from './platform-bridge';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';
import { SessionLifecycleService } from './session-lifecycle.service';
import { ClientStorage } from './client-storage';
import { WebPushService } from './web-push.service';
import { UserService } from './user.service';
import { BrowserFeedCompletions } from './browser-feed-completions.service';
import { DesktopBadgeService } from './desktop-badge.service';
import { ForegroundPresentation } from './foreground-presentation.service';

/** Relay browser projection changes and answer native session-bound Chatbox queries. */
@Injectable({ providedIn: 'root' })
export class UnreadAttentionService {
  private readonly convList = inject(ConversationService);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly webdb = inject(ClientStorage);
  private readonly user = inject(UserService);
  private readonly webPush = inject(WebPushService);
  private readonly baseTitle =
    typeof document !== 'undefined' ? document.title : 'SOMS';
  private readonly focused = inject(ForegroundPresentation).focused;
  private readonly unreadTotal = computed(() =>
    this.convList.items().reduce((sum, item) => sum + Math.max(0, item.unreadCount), 0),
  );

  constructor() {
    const platform = inject(PLATFORM);
    const kind = platform.kind;
    if (typeof document === 'undefined') return;
    if (kind !== 'browser') {
      // Rust checks host focus at delivery time. WebView focus is not app focus.
      const activation = inject(ChatboxActivationService);
      const owner = inject(DestroyRef);
      void platform.notificationHost.answerFocusQueries(sessionUuid => {
        if (owner.destroyed) return undefined;
        const scope = this.lifecycle.capture();
        if (scope.sessionId !== sessionUuid || !this.lifecycle.isCurrent(scope)) return undefined;
        return activation.activeThreadId() ?? null;
      }).then(stop => {
        if (owner.destroyed) stop();
        else owner.onDestroy(stop);
      }).catch(error => console.warn('[notification] focus listener failed', error));
    }
    if (kind === 'android') return;
    if (kind === 'desktop') inject(DesktopBadgeService);
    effect(() => {
      const count = this.unreadTotal();
      document.title =
        count > 0 && !this.focused()
          ? `(${count}) ${this.baseTitle}`
          : this.baseTitle;
    });
    if (kind === 'browser') {
      inject(BrowserFeedCompletions).stateCommitted$
        .pipe(takeUntilDestroyed())
        .subscribe(() => {
          void this.user.refreshCommittedStateFeed().catch(error =>
            console.warn('[state-feed] committed projection failed', error));
        });
      this.webdb.notificationTargetChanges$
        .pipe(takeUntilDestroyed())
        .subscribe((batch) => {
          const scope = this.lifecycle.capture();
          void this.webPush
            .worker()
            .then((registration) => {
              if (this.lifecycle.isCurrent(scope))
                registration?.active?.postMessage({
                  type: SOMS_NOTIF_MSG.TARGET_CHANGED,
                  loginSessionId: scope.sessionId,
                  target: batch.target,
                });
            })
            .catch((error) =>
              console.warn('[notification] worker unavailable', error),
            );
        });
    }
  }
}
