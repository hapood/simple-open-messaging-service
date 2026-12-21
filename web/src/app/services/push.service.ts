import { parseNotificationIntent } from '../../../../shared/notification-opening';
import { Injectable, Injector, inject, isDevMode } from '@angular/core';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';
import { PLATFORM } from './platform-bridge';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';
import {
  PushRegistrationService,
  type PushRegistration,
} from './push-registration.service';
import { uuid } from '../lib/uuid';

import type { FirebaseClientConfigPayload } from './push/firebase-client-config';

/** Android FCM adapter and notification navigation. The shared session coordinator owns registration. */
@Injectable({ providedIn: 'root' })
export class PushService {
  // AuthService creates this adapter during session bootstrap. Resolve the
  // navigation coordinator only when the root installs tap handling, after
  // authentication initialization, so it cannot eagerly create the chat data layer.
  private readonly injector = inject(Injector);
  private readonly registration = inject(PushRegistrationService);
  private readonly platform = inject(PLATFORM);

  /** Wire up at app boot (AppComponent). Self-guards to a no-op outside the Tauri shell. */
  init() {
    if (this.platform.kind === 'browser') return;
    // Kotlin → JS: token rotation (onNewToken / first fetch). Store + attempt registration.
    window.__SOMS_FCM_TOKEN__ = (t) => this.onToken(t);
    window.__SOMS_NOTIFICATION_OPEN__ = (raw) => this.openInjected(raw);
    void this.platform.notificationHost.attachClicks().catch(error =>
      console.warn('[notification] click attach failed', error));
    // Recover anything emitted before Angular booted. getToken() is a synchronous bridge
    // read; if the shell already has a token, use it (the live hook may have been missed).
    this.recoverPushToken();
    // The native Firebase client config is NOT synced here at boot — it is applied in the server-config
    // flow (server-config-page.finalize) from the config folded into /client/compat, and the native
    // SomsApplication.onCreate cold-start reader covers boot from the persisted value. No separate fetch.
  }

  /** Desktop has no FCM bridge. A missing Android bridge still throws. */
  private recoverPushToken(): void {
    try {
      const token = this.platform.fcm.getToken();
      if (token) this.onToken(token);
      else this.platform.fcm.requestToken();
      this.registration.setAdapter({
        read: async () => {
          const current = this.platform.fcm.getToken();
          return current ? { platform: 'ANDROID', token: current } : null;
        },
        create: (replace) => this.createRegistration(replace),
      });
    } catch (error) {
      if (!(error instanceof UnsupportedCapabilityError)) throw error;
    }
  }

  private createRegistration(
    replace: boolean,
  ): Promise<PushRegistration | null> {
    return new Promise((resolve, reject) => {
      const requestId = uuid();
      const timer = setTimeout(() => {
        window.__SOMS_FCM_REGISTRATION__ = undefined;
        reject(new Error('FCM registration timed out'));
      }, 30000);
      window.__SOMS_FCM_REGISTRATION__ = (result) => {
        if (result.requestId !== requestId) return;
        clearTimeout(timer);
        window.__SOMS_FCM_REGISTRATION__ = undefined;
        if (result.token) resolve({ platform: 'ANDROID', token: result.token });
        else reject(new Error(result.error ?? 'FCM registration failed'));
      };
      try {
        this.platform.fcm.preparePushRegistration(requestId, replace);
      } catch (error) {
        clearTimeout(timer);
        window.__SOMS_FCM_REGISTRATION__ = undefined;
        reject(error);
      }
    });
  }

  /** Apply a server-provided Firebase client config to native so the Android shell (re)initializes
   *  FirebaseApp. Called from the server-config flow with the config folded into /client/compat (the APK
   *  ships without google-services.json; each server publishes its own — no separate /push/firebase-config
   *  fetch). Android-only (desktop has no Firebase). The 4 fields are only re-pushed when they actually
   *  change (avoids needless token churn on identical config); an explicit {configured:false} clears native
   *  Firebase. Unsupported hosts skip. A missing Android bridge still throws. */
  applyFirebaseConfig(
    data: FirebaseClientConfigPayload | null | undefined,
  ): void {
    let current: string | null;
    try {
      current = this.platform.fcm.getFirebaseConfig();
    } catch (error) {
      if (!(error instanceof UnsupportedCapabilityError)) throw error;
      if (isDevMode()) console.info('firebase config: skipped (unsupported host)');
      return;
    }
    if (isDevMode()) {
      console.info('firebase config: bridge read start', {
        configured: !!data?.configured,
      });
    }
    if (!data || !data.configured) {
      // Server explicitly has no FCM client config → clear native Firebase.
      if (isDevMode()) {
        console.info('firebase config: bridge read complete', {
          hasCurrentConfig: current !== null,
        });
      }
      if (current !== null) {
        this.platform.fcm.setFirebaseConfig(null);
        if (isDevMode())
          console.info('firebase config: native clear dispatched');
      } else if (isDevMode()) {
        console.info('firebase config: unchanged (already clear)');
      }
      return;
    }
    const next = JSON.stringify({
      apiKey: data.apiKey,
      projectId: data.projectId,
      appId: data.appId,
      gcmSenderId: data.gcmSenderId,
    });
    if (isDevMode()) {
      console.info('firebase config: bridge read complete', {
        hasCurrentConfig: current !== null,
        changed: current !== next,
      });
    }
    if (current !== next) {
      this.platform.fcm.setFirebaseConfig(next);
      if (isDevMode())
        console.info('firebase config: native reconfigure dispatched');
    } else if (isDevMode()) {
      console.info('firebase config: unchanged');
    }
  }

  /** HELLO supplies the registration revision; notification permission is coordinated separately. */
  onLogin() {
    if (this.platform.kind === 'browser') return;
    this.registration.refresh();
  }

  /** Native token rotation is another event-driven registration trigger. */
  private onToken(_token: string) {
    this.registration.refresh();
  }

  /** Open the tapped thread via the nav state machine (the URL mirror updates `/chat/:id`; ChatPane renders
   *  from ConversationListService.activeThreadId which the home shell syncs from the state machine). */
  private openRaw = '';

  private openInjected(raw: string) {
    this.openRaw = raw;
    try {
      const intent = parseNotificationIntent(JSON.parse(raw));
      if (!intent) return;
      this.injector.get(ThreadNavigationIntentService).offer(intent, {
        isAvailable: () => this.openRaw === raw,
        consumed: () => {
          if (this.openRaw === raw) this.openRaw = '';
          return this.platform.notificationHost.consumeClick(intent.loginSessionId, intent.notificationId);
        },
      });
    } catch {
      // Malformed payloads must not become unfenced raw navigation.
    }
  }

}
