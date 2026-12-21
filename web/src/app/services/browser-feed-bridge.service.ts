import { injectPlatform } from './platform-bridge';
import { DestroyRef, Injectable, Injector, inject } from '@angular/core';
import { BrowserFeedCompletions } from './browser-feed-completions.service';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';
import { Observable, defer, from, switchMap, timeout } from 'rxjs';
import { SessionLifecycleService, type SessionWorkScope } from './session-lifecycle.service';
import { getPushWorkerRegistration } from './push-worker-registration';
import { SOMS_NOTIF_MSG, parseSwNotifMessage } from './sw-notif-protocol';

/** App-owned transport only. The Service Worker owns feed synchronization and notifications. */
@Injectable({ providedIn: 'root' })
export class BrowserFeedBridge {
  private readonly platform = injectPlatform();
  private readonly sessions = inject(SessionLifecycleService);
  private readonly injector = inject(Injector);
  readonly stateCommitted$ = inject(BrowserFeedCompletions).stateCommitted$;

  constructor() {
    if ((this.platform.kind !== 'browser') || !('serviceWorker' in navigator)) return;
    const replies = new Set<() => void>();
    const receive = (event: MessageEvent) => {
      const message = parseSwNotifMessage(event.data);
      const scope = this.sessions.capture();
      if (!message) return;
      if (message.type === SOMS_NOTIF_MSG.OPEN) {
        const reply = event.ports[0];
        if (!reply) return;
        if (message.loginSessionId !== scope.sessionId || !this.sessions.isCurrent(scope)) {
          reply.postMessage('rejected');
          reply.close();
          return;
        }
        let available = true;
        const retire = () => {
          if (!available) return;
          available = false;
          clearTimeout(lifetime);
          scope.signal.removeEventListener('abort', reject);
          replies.delete(reject);
          reply.onmessage = null;
          reply.onmessageerror = null;
          reply.close();
        };
        const reject = () => {
          if (!available) return;
          try { reply.postMessage('rejected'); }
          finally { retire(); }
        };
        const lifetime = setTimeout(reject, 30_000);
        replies.add(reject);
        scope.signal.addEventListener('abort', reject, { once: true });
        if (scope.signal.aborted) {
          reject();
          return;
        }
        reply.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (data === 'expired') retire();
        };
        reply.onmessageerror = retire;
        try {
          this.injector.get(ThreadNavigationIntentService).offer(message, {
            isAvailable: () => available,
            consumed: () => {
              if (!available) return;
              try { reply.postMessage('consumed'); }
              finally { retire(); }
            },
          }, scope);
        } catch (error) {
          try { reply.postMessage('rejected'); }
          finally { retire(); }
          console.warn('[notification] navigation admission failed', error);
        }
        return;
      }
    };
    navigator.serviceWorker.addEventListener('message', receive);
    inject(DestroyRef).onDestroy(() => {
      navigator.serviceWorker.removeEventListener('message', receive);
      for (const reject of replies) reject();
    });
  }

  private async nativeHomeReady(scope: SessionWorkScope): Promise<void> {
    this.sessions.assertCurrent(scope);
    if (scope.signal.aborted || !scope.sessionId) {
      throw new Error('Notification home ready session ended');
    }
    await this.platform.notificationHost.homeReady(scope.sessionId);
    this.sessions.assertCurrent(scope);
  }

  initializeHome(): Observable<void> {
    return defer(() => {
      const scope = this.sessions.capture();
      if (!scope.sessionId) throw new Error('Home notifications require a login session');
      if ((this.platform.kind !== 'browser')) return from(this.nativeHomeReady(scope));
      return from(getPushWorkerRegistration()).pipe(switchMap(registration => {
        this.sessions.assertCurrent(scope);
        const worker = registration?.active;
        if (!worker) throw new Error('Notifications require an active Service Worker');
        return new Observable<void>(subscriber => {
          const channel = new MessageChannel();
          const abort = () => subscriber.error(new Error('Notification cleanup session ended'));
          scope.signal.addEventListener('abort', abort, { once: true });
          channel.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
            if (!data || typeof data !== 'object' || !('ok' in data)) {
              subscriber.error(new Error('Invalid notification cleanup response'));
              return;
            }
            if (data.ok !== true) {
              subscriber.error(new Error('Notification cleanup failed'));
              return;
            }
            subscriber.next();
            subscriber.complete();
          };
          if (scope.signal.aborted) abort();
          else {
            try {
              worker.postMessage({
                type: SOMS_NOTIF_MSG.HOME_INITIALIZE,
                loginSessionId: scope.sessionId,
              }, [channel.port2]);
            } catch (error) {
              subscriber.error(error);
            }
          }
          return () => {
            scope.signal.removeEventListener('abort', abort);
            channel.port1.close();
            channel.port2.close();
          };
        });
      }), timeout({ first: 20_000 }));
    });
  }

  async wake(event: string, value: unknown): Promise<void> {
    if ((this.platform.kind !== 'browser') || !['HELLO', 'THREAD_FEED_UPDATED', 'STATE_FEED_UPDATED'].includes(event)) return;
    const scope = this.sessions.capture();
    if (!scope.sessionId || !this.sessions.isCurrent(scope)) return;
    const data = value as Record<string, unknown> | undefined;
    const registration = await getPushWorkerRegistration();
    this.sessions.assertCurrent(scope);
    if (!registration?.active) throw new Error('Feed synchronization requires an active Service Worker');
    registration.active.postMessage({
      type: SOMS_NOTIF_MSG.SYNC,
      loginSessionId: scope.sessionId,
      targets: event === 'HELLO'
        ? [{ stream: 'thread', feedId: data?.['threadFeedEndId'] },
           { stream: 'state', feedId: data?.['stateFeedEndId'] }]
        : event === 'THREAD_FEED_UPDATED'
          ? [{ stream: 'thread', feedId: data?.['threadFeedEndId'] }]
          : [{ stream: 'state', feedId: data?.['feedId'] }],
    });
  }
}
