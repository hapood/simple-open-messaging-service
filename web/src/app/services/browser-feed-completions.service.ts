import { injectPlatform } from './platform-bridge';
import { DestroyRef, Injectable, Injector, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { BrowserClientStorage } from './browser-client-storage';
import { ClientStorage } from './client-storage';
import { ConversationFeedCompletions } from './conversation/feed-completions.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { SOMS_NOTIF_MSG, parseSwNotifMessage } from './sw-notif-protocol';

/** Receives executor completions, never database broadcasts, for the active login. */
@Injectable({ providedIn: 'root' })
export class BrowserFeedCompletions {
  private readonly platform = injectPlatform();
  private readonly sessions = inject(SessionLifecycleService);
  private readonly injector = inject(Injector);
  private readonly completions = inject(ConversationFeedCompletions);
  private readonly stateCommits = new Subject<number>();
  readonly stateCommitted$ = this.stateCommits.asObservable();

  constructor() {
    if ((this.platform.kind !== 'browser') || !('serviceWorker' in navigator)) return;
    const receive = (event: MessageEvent<unknown>) => {
      const message = parseSwNotifMessage(event.data);
      if (!message || message.type === SOMS_NOTIF_MSG.OPEN) return;
      const scope = this.sessions.capture();
      if (message.loginSessionId !== scope.sessionId || !this.sessions.isCurrent(scope)) return;
      if (message.type === SOMS_NOTIF_MSG.THREAD_COMMITTED)
        this.completions.deliver({ userId: message.userId, feedId: message.feedId });
      else this.stateCommits.next(message.feedId);
      // Completion subscribers may synchronously end the session.
      if (!this.sessions.isCurrent(scope)) return;
      const storage = this.injector.get(ClientStorage);
      if (storage instanceof BrowserClientStorage) {
        void storage.schedulePendingResources().catch(error =>
          console.warn('[feed] resource scheduling failed', error),
        );
      }
    };
    navigator.serviceWorker.addEventListener('message', receive);
    inject(DestroyRef).onDestroy(() => {
      navigator.serviceWorker.removeEventListener('message', receive);
    });
  }
}
