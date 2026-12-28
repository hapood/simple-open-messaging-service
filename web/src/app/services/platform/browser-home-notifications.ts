import { DestroyRef, Injectable, Injector, inject } from '@angular/core';
import { ChatboxActivationService } from '../chatbox-activation.service';
import { ForegroundPresentation } from '../foreground-presentation.service';
import { ThreadNavigationIntentService } from '../thread-navigation-intent.service';
import { Observable, defer, firstValueFrom, of, switchMap, timeout } from 'rxjs';
import { SessionLifecycleService } from '../session-lifecycle.service';
import type { HomeNotifications } from './notification-host';
import { activePushWorker } from '../push-worker-registration';
import { SOMS_NOTIF_MSG, parseSwNotifMessage } from '../sw-notif-protocol';

/** Owns browser notification cleanup and click acknowledgements. */
@Injectable({ providedIn: 'root' })
export class BrowserHomeNotifications implements HomeNotifications {
  private pending?: { loginSessionId: string; cancel: () => void };
  private readonly sessions = inject(SessionLifecycleService);
  private readonly injector = inject(Injector);

  constructor() {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    const replies = new Set<() => void>();
    const receive = (event: MessageEvent) => {
      const message = parseSwNotifMessage(event.data);
      if (!message) return;
      const scope = this.sessions.capture();
      if (message.type === SOMS_NOTIF_MSG.FOCUSED_THREAD) {
        const reply = event.ports[0];
        if (!reply) return;
        try {
          if (message.loginSessionId !== scope.sessionId || !this.sessions.isCurrent(scope)) return;
          const focused = this.injector.get(ForegroundPresentation).focused();
          const threadId = focused ? this.injector.get(ChatboxActivationService).activeThreadId() : null;
          reply.postMessage({ loginSessionId: scope.sessionId, threadId: threadId ?? null });
        } finally {
          reply.close();
        }
        return;
      }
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
    workers.addEventListener('message', receive);
    inject(DestroyRef).onDestroy(() => {
      workers.removeEventListener('message', receive);
      for (const reject of replies) reject();
    });
  }

  async homeReleased(loginSessionId: string): Promise<void> {
    if (this.pending?.loginSessionId === loginSessionId) this.pending.cancel();
  }

  async homeReady(loginSessionId: string): Promise<void> {
    const scope = this.sessions.capture();
    if (scope.sessionId !== loginSessionId) throw new Error('Home session expired');
    this.pending?.cancel();
    const controller = new AbortController();
    const pending = { loginSessionId, cancel: () => controller.abort() };
    this.pending = pending;
    try {
      await firstValueFrom(defer(activePushWorker).pipe(switchMap(worker => {
        this.sessions.assertCurrent(scope);
        controller.signal.throwIfAborted();
        if (!worker) {
          console.warn('[feed] Push worker unavailable; using foreground synchronization.');
          return of(undefined);
        }
        return new Observable<void>(subscriber => {
          const channel = new MessageChannel();
          const abort = () => subscriber.error(new Error('Notification cleanup session ended'));
          controller.signal.addEventListener('abort', abort, { once: true });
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
          subscriber.add(() => {
            controller.signal.removeEventListener('abort', abort);
            channel.port1.close();
            channel.port2.close();
          });
          worker.postMessage({
            type: SOMS_NOTIF_MSG.HOME_INITIALIZE,
            loginSessionId,
          }, [channel.port2]);
        });
      }), timeout({ first: 20_000 })));
    } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }
}
