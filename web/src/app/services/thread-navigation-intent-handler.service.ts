import { DestroyRef, Injectable, Injector, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { defer } from 'rxjs';
import { NavStateMachineService } from './nav-state.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import type { NotificationReply, ThreadNavigationIntent } from './thread-navigation-intent';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';

/** Invoke navigation directly; notification delivery does not own a navigation queue. */
@Injectable({ providedIn: 'root' })
export class ThreadNavigationIntentHandler extends ThreadNavigationIntentService {
  private readonly nav = inject(NavStateMachineService);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  offer(
    intent: ThreadNavigationIntent,
    reply: NotificationReply,
    scope = this.lifecycle.capture(),
  ): void {
    // The bridge has decoded the shared contract. Navigation checks ownership,
    // not a second, weaker interpretation of the notification payload.
    const current = () => reply.isAvailable() && this.lifecycle.isCurrent(scope) &&
      intent.loginSessionId === scope.sessionId;
    if (!current()) return;
    const consumed = () => {
      try {
        const result = reply.consumed();
        if (result) void result.catch(error =>
          console.warn('[notification] acknowledgement failed', error));
      } catch (error) {
        console.warn('[notification] acknowledgement failed', error);
      }
    };
    if (intent.target.kind === 'friend-requests') {
      defer(() => import('./dialog.service')).pipe(
        takeUntilDestroyed(this.destroyRef),
      ).subscribe({
        next: ({ DialogService }) => {
          if (!current() || !this.nav.returnToThreadList()) return;
          this.injector.get(DialogService).openFriendRequests('pending');
          consumed();
        },
        error: error => console.warn('[notification] dialog loading failed', error),
      });
      return;
    }
    // The destination owns data loading; no conversation-list projection wait.
    if (this.nav.openExternalChat(intent.target.threadId, intent.latestSeq ?? 0)) {
      // TODO: Route group applications through the mounted Chatbox's actual ref.
      consumed();
    }
  }
}
