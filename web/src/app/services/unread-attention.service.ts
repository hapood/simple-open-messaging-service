import {
  Injectable,
  computed,
  effect,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ConversationService } from './conversation.service';
import { PLATFORM } from './platform-bridge';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';
import { SessionLifecycleService } from './session-lifecycle.service';
import { ClientStorage } from './client-storage';
import { WebPushService } from './web-push.service';
import { UserService } from './user.service';
import { BrowserFeedBridge } from './browser-feed-bridge.service';
import { DesktopBadgeService } from './desktop-badge.service';
import { ForegroundPresentation } from './foreground-presentation.service';

/** Browser: bridge worker-projected updates to the push service worker, and answer active-chat
 * queries. Android sends only the selected chat to native; Rust projects its notifications. */
@Injectable({ providedIn: 'root' })
export class UnreadAttentionService {
  private readonly convList = inject(ConversationService);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly webdb = inject(ClientStorage);
  private readonly user = inject(UserService);
  private readonly feedBridge = inject(BrowserFeedBridge);
  private readonly webPush = inject(WebPushService);
  private readonly baseTitle =
    typeof document !== 'undefined' ? document.title : 'SOMS';
  private readonly focused = inject(ForegroundPresentation).focused;
  // TODO: Consume the shared focused-thread projection once host foreground/focus
  // facts are unified across web and native. Do not derive a platform-specific
  // focused thread inside notification consumers.
  private readonly unreadTotal = computed(() =>
    this.convList.items().reduce((sum, item) => sum + Math.max(0, item.unreadCount), 0),
  );

  constructor() {
    const platform = inject(PLATFORM);
    const kind = platform.kind;
    if (typeof document === 'undefined') return;
    if (kind === 'android') {
      // TODO: Replace route-selected active-thread publication with the unified
      // Web focusedThread projection: Rust app-focus facts + active Chatbox identity.
      // Publish explicit focus loss as well as thread changes through a Rust command.
      // Rust validates session/generation and cancels stale work before delivery.
      // Kotlin no longer accepts a separate active-thread setter.
      // Session notification clearing remains in the native session lifecycle.
      // New focusedThread publication must own explicit blur/teardown invalidation.
      return;
    }
    if (kind === 'desktop') inject(DesktopBadgeService);
    // TODO: Replace route-derived presentation identity with effective focused
    // Chatbox thread identity. Active selection alone does not suppress attention;
    // foreground focus is required, but viewport pinning/atBottom is not. Migrate
    // adapter presentation context and notification decisions together, including
    // focus loss. Keep peer-only notification eligibility separate from self-inclusive
    // thread preview and do not treat suppression as a server read acknowledgement.
    // TODO: Subscribe to unified focusedThread changes, including loss, and notify
    // the matching adapter. No route-derived presentation effect remains here.
    // Native app-focus facts originate in Rust; Web publishes the composed thread
    // back with session/generation protection. Do not infer it from tab readiness.
    effect(() => {
      const count = this.unreadTotal();
      document.title =
        count > 0 && !this.focused()
          ? `(${count}) ${this.baseTitle}`
          : this.baseTitle;
    });
    if (kind === 'browser') {
      this.feedBridge.stateCommitted$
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
