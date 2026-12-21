import { Injectable, inject, signal } from '@angular/core';
import { PLATFORM } from './platform-bridge';

/** FCM status shape returned by the `SomsFcm.getFcmStatus` bridge (JSON-decoded). */
export interface FcmStatus {
  /** Whether native currently holds an FCM token. Absence does not imply missing Play services:
   *  configuration, connectivity, or an in-flight fetch can also leave the token unavailable. */
  hasToken: boolean;
  /** Epoch ms of the last FCM availability check. 0 = never. */
  lastCheck: number;
  playServicesAvailable: boolean;
  playServicesStatus: string;
  tokenError: string | null;
}

/** System notification-permission status returned by the `SomsFcm.getNotificationStatus` bridge. */
export interface NotifStatus {
  /** Master app-level notification toggle (areNotificationsEnabled) — covers pre-13 default-on and
   *  post-13 granted. False = the OS will suppress every one of our notifications. */
  enabled: boolean;
  /** Whether requesting the permission right now would surface the system prompt (Android 13+, not yet
   *  enabled, and not permanently denied). False → the panel must route the user to system settings. */
  canRequest: boolean;
}

/**
 * Controls Android's background message-delivery preferences — the WorkManager 6h poller and the
 * dataSync foreground service — plus the FCM availability readout. Mirrors the ThemeService /
 * LanguageService preference pattern, with the same justified storage exception: the native code is
 * the source of truth (SomsSecureStore for the toggles; the in-memory token + lastCheck for FCM),
 * because the WorkManager worker and FGS fire with no WebView alive. JS reads/writes via the
 * `SomsFcm` `@JavascriptInterface`.
 *
 * `providedIn: 'root'`; eagerly instantiated by injecting it into AppComponent so the preferences are
 * re-applied to the native schedules at every boot. Off Android the capability throws when called.
 */
@Injectable({ providedIn: 'root' })
export class BackgroundSyncService {
  private readonly fcm = inject(PLATFORM).fcm;

  /** Whether the 6-hour WorkManager poll is enabled (Kotlin default true). */
  readonly enabled = signal(true);

  /** Whether the dataSync foreground service is enabled (Kotlin default true). */
  readonly fgsEnabled = signal(true);

  /** Native FCM diagnostics, refreshed while the push settings panel is visible. */
  readonly fcmStatus = signal<FcmStatus>(this.emptyFcmStatus());

  /** System notification-permission snapshot. Refreshed by [refreshNotifStatus]. */
  readonly notifStatus = signal<NotifStatus>({ enabled: true, canRequest: false });

  /** Away-notification grouping — "thread" (one card per conversation, Kotlin default) or "all" (one folded
   *  card). Read from native at boot; written through [setGrouping] (the next background fetch sends it). */
  readonly previewMode = signal<'message' | 'private'>('message');

  readonly alertPolicy = signal<
    'cooldown_2s' | 'cooldown_5s' | 'once_per_thread'
  >('cooldown_5s');

  setEnabled(enabled: boolean): void {
    this.enabled.set(enabled);
    this.fcm.setPollingEnabled(enabled);
  }

  /** Set the away-notification grouping pref — persists to SomsSecureStore; takes effect on the next fetch. */
  setPreviewMode(mode: 'message' | 'private'): void {
    this.previewMode.set(mode);
    this.fcm.setNotificationPreviewMode(mode);
  }

  setAlertPolicy(
    policy: 'cooldown_2s' | 'cooldown_5s' | 'once_per_thread',
  ): void {
    this.alertPolicy.set(policy);
    this.fcm.setNotificationAlertPolicy(policy);
  }

  setFgsEnabled(enabled: boolean): void {
    this.fgsEnabled.set(enabled);
    this.fcm.setForegroundServiceEnabled(enabled);
  }

  /** Next scheduled WorkManager poll (epoch ms), or -1 if not scheduled. */
  nextPullTime(): number {
    return this.fcm.getNextPullTime();
  }

  /** Manual "check now": force an FCM token fetch (bypassing the daily gate) and re-read the status.
   *  The Kotlin fetch is async, so the status is re-read after a short delay to reflect the result. */
  requestFcmCheck(): void {
    this.fcm.requestFcmCheck();
    window.setTimeout(() => this.refreshFcmStatus(), 2500);
  }

  /** Read current native diagnostics without starting a token fetch. */
  refreshFcmStatus(): void {
    this.fcmStatus.set(this.readFcmStatus());
  }

  private readFcmStatus(): FcmStatus {
    const raw = this.fcm.getFcmStatus();
    try {
      const j = JSON.parse(raw) as Partial<FcmStatus>;
      return {
        hasToken: !!j.hasToken,
        lastCheck: Number(j.lastCheck) || 0,
        playServicesAvailable: j.playServicesAvailable !== false,
        playServicesStatus:
          typeof j.playServicesStatus === 'string'
            ? j.playServicesStatus
            : 'UNKNOWN',
        tokenError: typeof j.tokenError === 'string' ? j.tokenError : null,
      };
    } catch {
      return this.emptyFcmStatus();
    }
  }

  private emptyFcmStatus(): FcmStatus {
    return {
      hasToken: false,
      lastCheck: 0,
      playServicesAvailable: false,
      playServicesStatus: 'UNKNOWN',
      tokenError: null,
    };
  }

  /** Re-read the system notification status from native. Call on panel open and on window focus (the user
   *  returns from system settings with a changed toggle). No-op off-Android (benign default). */
  refreshNotifStatus(): void {
    this.notifStatus.set(this.readNotifStatus());
  }

  /** Fire the system POST_NOTIFICATIONS prompt (Android 13+, only when `canRequest`). The prompt is modal
   *  and resolves on the user's timing, so the status is re-read after a short delay to catch the common
   *  fast-response case; the panel's focus listener catches a slower response or a system-settings round-trip. */
  requestPermission(): void {
    this.fcm.requestNotificationPermission();
    window.setTimeout(() => this.notifStatus.set(this.readNotifStatus()), 800);
  }

  /** Open the system per-app notification settings — the manual path when `canRequest` is false
   *  (permanently denied on 13+, or pre-13 where there's no runtime prompt). */
  openSystemSettings(): void {
    this.fcm.openNotificationSettings();
  }

  private readNotifStatus(): NotifStatus {
    const raw = this.fcm.getNotificationStatus();
    try {
      const j = JSON.parse(raw) as Partial<NotifStatus>;
      return { enabled: !!j.enabled, canRequest: !!j.canRequest };
    } catch {
      return { enabled: true, canRequest: false };
    }
  }
}
