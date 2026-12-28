import {
  DestroyRef,
  Injectable,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';
import { BROWSER_SESSION } from './browser-session.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { AuthService } from './auth.service';
import { activePushWorker } from './push-worker-registration';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';
import { WebsocketService } from './websocket.service';
import { UserService } from './user.service';
import { ThreadRepository } from './thread-store.service';
import { PLATFORM } from './platform-bridge';

/** Application-session realtime orchestration. Transport reports events; auth owns session actions.
 * Browser foreground recovery lives here; native connection owners keep their foreground lifecycle. */
@Injectable({ providedIn: 'root' })
export class SseLifecycleService {
  private readonly platform = inject(PLATFORM);
  private readonly wakeFeed = inject(PLATFORM_PROVIDERS).browserFeedWake();
  private readonly browserSession = inject(BROWSER_SESSION);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly auth = inject(AuthService);
  private readonly ws = inject(WebsocketService);
  // Android may replay cached HELLO synchronously from connect(), before the home route mounts.
  // Repository consumers must exist before any authentication/origin effect can start receiving.
  private readonly threads = inject(ThreadRepository);
  private readonly user = inject(UserService);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    // Install reactions before restoration or any effect can start receiving, including cached HELLO.
    this.ws.forcedLogout$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.auth.redoLoginAuth());
    this.ws.eventSubject
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((message) => {
        const dispatch = () => {
          this.forwardPushState(message.event, message.data);
          void this.wakeFeed?.(message.event, message.data).catch(error =>
            console.warn('[feed] synchronization failed', error));
        };
        if (message.event !== 'HELLO') return dispatch();
        const data = message.data as { userId: number; sessionId: number; profileRev?: number } | undefined;
        if (!data || !Number.isSafeInteger(data.userId) || data.userId <= 0 ||
            !Number.isSafeInteger(data.sessionId) || data.sessionId <= 0) return;
        // A HELLO is only usable after its identity survives the cross-check
        // against the admitted account; a mismatched stream must not feed
        // synchronization or persist a wrong identity.
        const establish = async () => {
          const scope = this.lifecycle.capture();
          try {
            await this.user.establishSession(
              data.userId,
              data.profileRev ?? 0,
              data.sessionId,
            );
          } catch (error) {
            if (this.lifecycle.isCurrent(scope)) {
              console.warn(
                '[session] HELLO identity rejected, disconnecting stream',
                error,
              );
              this.ws.disconnect();
            }
            return;
          }
          if (!this.lifecycle.isCurrent(scope)) return;
          if (this.browserSession) {
            if (scope.sessionId !== this.browserSession.currentSession?.id)
              return;
            try {
              await this.browserSession.bindIdentity({
                userId: data.userId,
                serverSessionId: data.sessionId,
              });
            } catch (error) {
              if (this.lifecycle.isCurrent(scope))
                console.warn(
                  '[session] server identity binding failed',
                  error,
                );
              return;
            }
          }
          if (this.lifecycle.isCurrent(scope)) dispatch();
        };
        void establish();
      });

    let previousOrigin: string | undefined;
    effect(() => {
      const authenticated = this.auth.loggedIn();
      const origin = this.platform.origin.apiOrigin();
      untracked(() => {
        if (!authenticated || !this.auth.isLoggedIn()) this.ws.disconnect();
        else {
          if (previousOrigin !== undefined && previousOrigin !== origin)
            this.ws.disconnect();
          this.ws.connect();
        }
        previousOrigin = origin;
      });
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.destroyRef.onDestroy(() =>
        document.removeEventListener(
          'visibilitychange',
          this.onVisibilityChange,
        ),
      );
    }
  }

  /** Bootstrap awaits restoration only after the transport's session reactions are installed. */
  restoreSession(): Promise<void> {
    return this.auth.restoreSession();
  }

  private onVisibilityChange = (): void => {
    if (this.platform.kind === 'browser' && document.visibilityState === 'visible') this.ws.connect();
  };

  /** Forward the session's server-side push slot (HELLO) to the push worker,
   * which owns subscription reconciliation on the browser platform. */
  private forwardPushState(event: string, data: unknown): void {
    if (event !== 'HELLO' || this.platform.kind !== 'browser') return;
    const hello = data as {
      sessionId?: number;
      push?: { token?: unknown } | null;
    } | null;
    if (!Number.isSafeInteger(hello?.sessionId) || (hello?.sessionId ?? 0) <= 0)
      return;
    const token = hello?.push?.token;
    void activePushWorker()
      .then((worker) =>
        worker?.postMessage({
          type: SOMS_NOTIF_MSG.PUSH_STATE,
          sessionId: hello!.sessionId,
          push: typeof token === 'string' ? { token } : null,
        }),
      )
      .catch((error) =>
        console.warn('[push] HELLO state forward failed', error),
      );
  }
}
