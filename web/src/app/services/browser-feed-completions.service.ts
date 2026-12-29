import { DestroyRef, Injectable, Injector, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { BrowserClientStorage } from './browser-client-storage';
import { ClientStorage } from './client-storage';
import { ConversationFeedCompletions } from './conversation/feed-completions.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { SOMS_NOTIF_MSG, parseSwNotifMessage, type SwNotifMessage } from './sw-notif-protocol';

/** Worker commits already reach every window. Only foreground commits need fan-out. */
@Injectable({ providedIn: 'root' })
export class BrowserFeedCompletions {
  private readonly sessions = inject(SessionLifecycleService);
  private readonly injector = inject(Injector);
  private readonly completions = inject(ConversationFeedCompletions);
  private readonly stateCommits = new Subject<number>();
  readonly stateCommitted$ = this.stateCommits.asObservable();
  private readonly channel = typeof BroadcastChannel === 'undefined'
    ? null : new BroadcastChannel('soms-feed-commits');

  constructor() {
    const receive = (event: MessageEvent<unknown>) => {
      const message = parseSwNotifMessage(event.data);
      if (message) this.deliver(message);
    };
    const workers = navigator.serviceWorker;
    workers?.addEventListener('message', receive);
    this.channel?.addEventListener('message', receive);
    inject(DestroyRef).onDestroy(() => {
      workers?.removeEventListener('message', receive);
      this.channel?.close();
    });
  }

  publish(message: SwNotifMessage): void {
    this.channel?.postMessage(message);
    this.deliver(message);
  }

  private deliver(message: SwNotifMessage): void {
    if (message.type === SOMS_NOTIF_MSG.OPEN || message.type === SOMS_NOTIF_MSG.FOCUSED_THREAD) return;
    const scope = this.sessions.capture();
    if (message.loginSessionId !== scope.sessionId || !this.sessions.isCurrent(scope)) return;
    if (message.type === SOMS_NOTIF_MSG.THREAD_COMMITTED)
      this.completions.deliver({ feedId: message.feedId, heads: message.heads });
    else this.stateCommits.next(message.feedId);
    // Completion subscribers may synchronously end the session.
    if (!this.sessions.isCurrent(scope)) return;
    const storage = this.injector.get(ClientStorage);
    if (storage instanceof BrowserClientStorage) {
      void storage.schedulePendingResources().catch(error =>
        console.warn('[feed] resource scheduling failed', error),
      );
    }
  }
}
