import { parseNotificationOpening } from '../../../../shared/notification-opening';
import {
  Injectable,
  computed,
  effect,
  inject,
  DestroyRef,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ConversationListService } from './conversation-list.service';
import {
  apiOrigin,
  isAndroidNative,
  isTauri,
  listenEvent,
  tauriInvoke,
} from './runtime';
import { BrowserNotificationAdapter } from './browser-notification.adapter';
import { TauriNotificationAdapter } from './tauri-notification.adapter';
import { NavStateMachineService } from './nav-state.service';
import { SOMS_NOTIF_MSG, parseSwNotifMessage } from './sw-notif-protocol';
import { SessionLifecycleService } from './session-lifecycle.service';
import { WebdbService } from './webdb.service';
import { WebPushService } from './web-push.service';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';
import { uuid } from '../lib/uuid';
import { notificationTarget } from './notification-routing';
import { UserService } from './user.service';
import { DesktopBadgeService } from './desktop-badge.service';
import { ForegroundPresentation } from './foreground-presentation.service';

/** Browser: bridge worker-projected updates to the push service worker, and answer active-chat
 * queries. Android sends only the selected chat to native; Rust projects its notifications. */
@Injectable({ providedIn: 'root' })
export class UnreadAttentionService {
  private readonly convList = inject(ConversationListService);
  private readonly nav = inject(NavStateMachineService);
  private readonly navigation = inject(ThreadNavigationIntentService);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly webdb = inject(WebdbService);
  private readonly user = inject(UserService);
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
  private navigationQueue: Promise<void> = Promise.resolve();
  private readonly browserAdapter?: BrowserNotificationAdapter;
  private readonly nativeAdapter?: TauriNotificationAdapter;

  constructor() {
    if (typeof document === 'undefined') return;
    if (isAndroidNative()) {
      // TODO: Replace route-selected active-thread publication with the unified
      // Web focusedThread projection: Rust app-focus facts + active Chatbox identity.
      // Publish explicit focus loss as well as thread changes through a Rust command.
      // Rust validates session/generation and cancels stale work before delivery.
      // Kotlin no longer accepts a separate active-thread setter.
      // Session notification clearing remains in the native session lifecycle.
      // New focusedThread publication must own explicit blur/teardown invalidation.
      return;
    }
    if (isTauri()) {
      this.nativeAdapter = new TauriNotificationAdapter();
      inject(DesktopBadgeService);
    }
    if (!this.nativeAdapter)
      this.browserAdapter = new BrowserNotificationAdapter();
    if (isTauri()) this.installDesktopNavigation();
    const message = (event: MessageEvent) => this.onSwMessage(event);
    navigator.serviceWorker?.addEventListener('message', message);
    this.destroyRef.onDestroy(() => {
      navigator.serviceWorker?.removeEventListener('message', message);
      // Closing the app is not logout; retain system notifications and activation receipts.
      this.nativeAdapter?.dispose();
    });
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
    this.lifecycle.invalidated$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.dismissActive());
    if (!isTauri()) {
      this.webdb.browserNotifications$
        .pipe(takeUntilDestroyed())
        .subscribe((batch) => {
          const scope = this.lifecycle.capture();
          void this.webPush
            .worker()
            .then((registration) => {
              if (this.lifecycle.isCurrent(scope))
                registration?.active?.postMessage({
                  type: SOMS_NOTIF_MSG.PRESENT,
                  ...batch,
                });
            })
            .catch((error) =>
              console.warn('[notification] worker unavailable', error),
            );
        });
    }
  }

  private installDesktopNavigation(): void {
    let destroyed = false;
    let unlisten: (() => void) | undefined;
    this.destroyRef.onDestroy(() => {
      destroyed = true;
      unlisten?.();
    });
    const consume = () => {
      const scope = this.lifecycle.capture();
      this.navigationQueue = this.navigationQueue
        .then(async () => {
          if (destroyed || !this.lifecycle.isCurrent(scope)) return;
          const tap = await tauriInvoke<{
            id: string;
            target?: unknown;
            latestSeq?: unknown;
          } | null>('desktop_notification_pending');
          const opening = parseNotificationOpening(tap);
          if (
            !tap ||
            destroyed ||
            !this.lifecycle.isCurrent(scope) ||
            typeof tap.id !== 'string' ||
            !tap.id.trim() ||
            !opening
          )
            return;
          this.navigation.offer(
            {
              source: 'desktop',
              id: tap.id,
              ...opening,
              acknowledge: () =>
                tauriInvoke<void>('desktop_notification_acknowledge', {
                  id: tap.id,
                  ...opening,
                }),
            },
            scope,
          );
        })
        .catch((error) =>
          console.warn('[notification] desktop navigation failed', error),
        );
    };
    void listenEvent('desktop-notification-open', consume)
      .then((stop) => {
        if (destroyed) {
          stop?.();
          return;
        }
        unlisten = stop;
        consume();
      })
      .catch((error) =>
        console.warn('[notification] desktop listener failed', error),
      );
  }

  private dismissActive(): void {
    if (this.nativeAdapter) void this.nativeAdapter.clear();
    else void this.browserAdapter?.clear();
  }

  private onSwMessage(event: MessageEvent): void {
    if (event.data?.type === SOMS_NOTIF_MSG.ACTIVE_CHAT_REQUEST) {
      event.ports[0]?.postMessage({
        // TODO: Reply with unified focusedThread once its producer is wired.
        // No confirmed focus is safer than suppressing from stale route selection.
        threadId: undefined,
      });
      return;
    }
    const data = parseSwNotifMessage(event.data);
    if (!data) return;
    if (
      data.type === SOMS_NOTIF_MSG.COMMITTED &&
      typeof data.userId === 'number'
    ) {
      void this.convList.refreshBackgroundThreadFeed(data.userId);
      if (data.stateCommitted) void this.user.refreshCommittedStateFeed();
    } else if (data.type === SOMS_NOTIF_MSG.OPEN) {
      const opening = parseNotificationOpening(data);
      if (!opening) return;
      window.focus();
      this.navigation.offer({
        source: 'web',
        id: uuid(),
        ...opening,
        sessionId: data.sessionId,
      });
    }
  }
}
