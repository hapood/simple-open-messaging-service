import { injectPlatform } from './platform-bridge';
import { Injectable, inject, signal } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { ToastService } from './toast.service';
import { BrowserAppStateStorage } from './browser-app-state-storage';
import { SessionStore } from './session/session-store';
import { SessionLifecycleService } from './session-lifecycle.service';
import { getPushWorkerRegistration, activePushWorker } from './push-worker-registration';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';

/** Browser push surface: permission and worker lifecycle only. Subscription
 * creation, rotation and server registration are platform capabilities owned
 * by the push Service Worker itself. */
@Injectable({ providedIn: 'root' })
export class WebPushService {
  private readonly platform = injectPlatform();
  private readonly transloco = inject(TranslocoService);
  private readonly toast = inject(ToastService);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly sessionStore = new SessionStore(
    new BrowserAppStateStorage(),
  );
  private initialized = false;

  readonly permission = signal<NotificationPermission | 'unsupported'>(
    typeof Notification !== 'undefined' && window.isSecureContext
      ? Notification.permission
      : 'unsupported',
  );

  async init(): Promise<void> {
    if ((this.platform.kind !== 'browser') || this.initialized) return;
    this.initialized = true;
    this.refreshPermission();
    window.addEventListener('focus', () => this.refreshPermission(), {
      passive: true,
    });
  }

  async onLogin(): Promise<void> {
    await this.init();
    this.refreshPermission();
  }

  async enable(): Promise<NotificationPermission | 'unsupported'> {
    if (typeof Notification === 'undefined' || !window.isSecureContext)
      return 'unsupported';
    const perm =
      Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission;
    this.permission.set(perm);
    if (perm !== 'granted') {
      this.toast.warn(this.transloco.translate('push.permissionDenied'));
      return perm;
    }
    await this.init();
    // The permission gesture is the only step that needs a window; the worker
    // owns subscription creation and registration from here.
    await this.worker();
    await this.requestWorkerRegistration();
    return perm;
  }

  private refreshPermission(): void {
    if (typeof Notification === 'undefined' || !window.isSecureContext) return;
    const before = this.permission();
    this.permission.set(Notification.permission);
    if (before !== 'granted' && this.permission() === 'granted')
      void this.requestWorkerRegistration();
  }

  /** Ask the push worker to reconcile its subscription now (granted permission). */
  private async requestWorkerRegistration(): Promise<void> {
    if (this.platform.kind !== 'browser') return;
    const worker = await activePushWorker();
    worker?.postMessage({ type: SOMS_NOTIF_MSG.PUSH_ENABLE });
  }

  /** Ensure the notification renderer is active before forwarding a projected worker batch. */
  async worker(): Promise<ServiceWorkerRegistration | null> {
    if ((this.platform.kind !== 'browser')) return null;
    const scope = this.lifecycle.capture();
    if (!scope.sessionId || !this.lifecycle.isCurrent(scope)) return null;
    const saved = await this.sessionStore.read();
    if (
      !this.lifecycle.isCurrent(scope) ||
      saved.lifecycleState !== 'active' ||
      saved.session?.id !== scope.sessionId ||
      !saved.identity
    )
      return null;
    if (
      typeof Notification === 'undefined' ||
      Notification.permission !== 'granted'
    )
      return null;
    const reg = await navigator.serviceWorker.register('/push/sw-push.js', {
      scope: '/push/',
      updateViaCache: 'none',
    });
    if (!reg.active) {
      const worker = reg.installing ?? reg.waiting;
      if (!worker) throw new Error('Push worker unavailable');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('Push worker activation timed out'));
        }, 20000);
        const cleanup = () => {
          clearTimeout(timer);
          worker.removeEventListener('statechange', changed);
        };
        const changed = () => {
          if (worker.state === 'activated') {
            cleanup();
            resolve();
          } else if (worker.state === 'redundant') {
            cleanup();
            reject(new Error('Push worker redundant'));
          }
        };
        worker.addEventListener('statechange', changed);
        changed();
      });
    }
    return this.lifecycle.isCurrent(scope) ? reg : null;
  }

  /** Release an existing subscription only. Logout must never register a new worker. */
  async unsubscribe(): Promise<void> {
    if ((this.platform.kind !== 'browser') || !('serviceWorker' in navigator)) return;
    const release = async () => {
      const reg = await getPushWorkerRegistration();
      const subscription = await reg?.pushManager.getSubscription();
      if (subscription && !(await subscription.unsubscribe())) {
        throw new Error('Could not cancel push subscription');
      }
    };
    // Serialize with worker registration so an older subscribe cannot finish after logout.
    if (navigator.locks)
      await navigator.locks.request('soms-push-registration', release);
    else await release();
  }
}
