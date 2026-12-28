import { parseNotificationIntent } from '../../../../shared/notification-opening';
import { Injectable, Injector, inject, isDevMode } from '@angular/core';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';
import { PLATFORM } from './platform-bridge';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';

import type { FirebaseClientConfigPayload } from './push/firebase-client-config';

/** Android notification navigation and native Firebase configuration. FCM token
 * registration is a native capability: Kotlin reports token facts to Rust, which
 * owns the session credential and registers with the server directly. */
@Injectable({ providedIn: 'root' })
export class PushService {
  // AuthService creates this adapter during session bootstrap. Resolve the
  // navigation coordinator only when the root installs tap handling, after
  // authentication initialization, so it cannot eagerly create the chat data layer.
  private readonly injector = inject(Injector);
  private readonly platform = inject(PLATFORM);

  /** Wire up at app boot (AppComponent). Self-guards to a no-op outside the Tauri shell. */
  init() {
    if (this.platform.kind === 'browser') return;
    window.__SOMS_NOTIFICATION_OPEN__ = (raw) => this.openInjected(raw);
    void this.platform.notificationHost.attachClicks().catch(error =>
      console.warn('[notification] click attach failed', error));
    // The native Firebase client config is NOT synced here at boot — it is applied in the server-config
    // flow (server-config-page.finalize) from the config folded into /client/compat, and the native
    // SomsApplication.onCreate cold-start reader covers boot from the persisted value. No separate fetch.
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

  /** HELLO-based registration is native; notification permission is coordinated separately. */
  onLogin() {
    if (this.platform.kind === 'browser') return;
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
