import { Injectable, effect, inject, signal } from '@angular/core';
import { AuthService } from './auth.service';
import { BackgroundSyncService } from './background-sync.service';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';
import { PLATFORM } from './platform-bridge';

/**
 * Coordinates the one-time automatic Android POST_NOTIFICATIONS prompt independently from
 * authentication and push-token registration.
 *
 * The prompt fires at most once per device, only after the initial launch splash has finished
 * and the user is logged in. Persistence lives in the device-local Android app preferences
 * (`SomsFcm.getNotifPermRequested`), so denying once suppresses future auto-prompts while
 * leaving manual re-enabling available in Settings.
 */
@Injectable({ providedIn: 'root' })
export class NotificationPermissionService {
  private readonly fcm = inject(PLATFORM).fcm;
  private readonly auth = inject(AuthService);
  private readonly bgSync = inject(BackgroundSyncService);
  private readonly launchReady = signal(false);
  private promptedThisSession = false;

  constructor() {
    effect(() => {
      if (!this.launchReady() || !this.auth.isLoggedIn()) return;
      this.maybePromptOnce();
    });
  }

  /** Signal that initial launch presentation has finished and the app UI is ready. */
  markLaunchReady(): void {
    this.launchReady.set(true);
  }

  private maybePromptOnce(): void {
    if (this.promptedThisSession) return;
    let requested = false;
    try {
      requested = this.fcm.getNotifPermRequested();
    } catch (error) {
      if (error instanceof UnsupportedCapabilityError) return;
      throw error;
    }
    if (requested) {
      this.promptedThisSession = true;
      return;
    }
    this.bgSync.refreshNotifStatus();
    const status = this.bgSync.notifStatus();
    if (status.enabled || !status.canRequest) {
      this.promptedThisSession = true;
      return;
    }
    this.promptedThisSession = true;
    this.bgSync.requestPermission();
  }
}
