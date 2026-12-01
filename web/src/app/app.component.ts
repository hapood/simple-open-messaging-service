import {
  afterNextRender,
  ApplicationRef,
  Component,
  HostListener,
  effect,
  inject,
  ChangeDetectionStrategy,
} from '@angular/core';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { ThemeService } from './services/theme.service';
import { LanguageService } from './services/language.service';
import { PushService } from './services/push.service';
import { NotificationPermissionService } from './services/notification-permission.service';
import { WebPushService } from './services/web-push.service';
import { SseLifecycleService } from './services/sse-lifecycle.service';
import { UnreadAttentionService } from './services/unread-attention.service';
import { BackgroundSyncService } from './services/background-sync.service';
import { NavStateMachineService } from './services/nav-state.service';
import { ClientCompatService } from './services/client-compat.service';
import { RouteService, PopupType } from './services/route.service';
import { DebugLogFabComponent } from './components/debug-log/debug-log-fab.component';
import { isTauri, isAndroid } from './services/runtime';
import {
  failNativeLaunch,
  finishNativeLaunch,
  hasNativeLaunch,
  setLaunchStage,
  waitForLaunchPaint,
} from './services/native-launch';
import { CallEventService } from './services/call-event.service';
import { CallOverlayService } from './services/call-overlay.service';
import { CallPresentationService } from './services/call-presentation.service';
import { ChatAppearanceService } from './services/chat-appearance.service';
import { UpdateBannerComponent } from './components/update-banner/update-banner.component';
import { ComposerGeometryService } from './services/composer-geometry.service';
import { AuthService } from './services/auth.service';
import { ConfigService } from './services/config.service';
import { NativeRecordingAdmissionService } from './services/native-recording-admission.service';
import { NativeShareService } from './services/native-share.service';
import { MsgService } from './services/message.service';
import { ToastService } from './services/toast.service';
import { SnackbarGeometryService } from './services/snackbar-geometry.service';
import { TranslocoService } from '@jsverse/transloco';
import { filter, firstValueFrom, take } from 'rxjs';
import { uuid } from './lib/uuid';
import { stringifyTextMessageContent } from '../../../shared/text-message-content';
import { MaterialDialogComponent } from './components/material-dialog/material-dialog.component';
import { ServerConfigPageComponent } from './pages/server-config-page/server-config-page.component';
import { ServerConfigDialogService } from './services/server-config-dialog.service';
import { SessionStartupService } from './services/session-startup.service';
import { MatDialog } from '@angular/material/dialog';
import { DatabaseInitDialogComponent } from './components/database-init-dialog/database-init-dialog.component';
import { IndicatorSlotComponent } from './components/indicator-slot/indicator-slot.component';
import { ConnectionBannerComponent } from './components/connection-banner/connection-banner.component';
import { AppBackDispatcherService } from './services/app-back-dispatcher.service';
import { AppLaunchOverlayComponent } from './components/app-launch-overlay/app-launch-overlay.component';
@Component({
  selector: 'app-root',
  imports: [
    RouterOutlet,
    AppLaunchOverlayComponent,
    IndicatorSlotComponent,
    ConnectionBannerComponent,
    DebugLogFabComponent,
    UpdateBannerComponent,
    MaterialDialogComponent,
    ServerConfigPageComponent,
  ],
  templateUrl: './app.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './app.component.scss',
})
export class AppComponent {
  protected readonly startup = inject(SessionStartupService);
  private readonly dialog = inject(MatDialog);
  private databaseDialogOpen = false;
  protected readonly serverConfigDialog = inject(ServerConfigDialogService);
  // Eagerly instantiate so their effects + listeners are live for the whole session.
  private readonly composerGeometry = inject(ComposerGeometryService);
  private readonly snackbarGeometry = inject(SnackbarGeometryService);
  // Register the Android ACTION_SEND pull hook before any recipient UI exists. Payloads remain native-owned
  // until the future forwarding flow explicitly acknowledges them.
  private readonly recordingAdmission = inject(NativeRecordingAdmissionService);
  private readonly nativeShare = inject(NativeShareService);
  private readonly messages = inject(MsgService);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);
  private readonly theme = inject(ThemeService);
  private readonly language = inject(LanguageService);
  // Reflect device-local chat display preferences for the virtual-scroll kernel's detached rows.
  private readonly chatAppearance = inject(ChatAppearanceService);
  // PushService.init() registers the FCM token-handoff hooks + recovers any cold-start deep link. Runs
  // once at boot; a no-op outside the Tauri shell (the hooks are never triggered by the browser).
  private readonly push = inject(PushService);
  // WebPushService.init() subscribes the browser/PWA to Web Push (VAPID). Self-guards to a no-op in
  // the Tauri shell and on unsupported browsers; surfaces a toast on permission/subscribe failures.
  private readonly webPush = inject(WebPushService);
  // Application-session realtime orchestration is initialized before session restoration. Browser
  // foreground recovery is renderer-owned; Android/desktop native connections keep their own lifecycle.
  private readonly sseLifecycle = inject(SseLifecycleService);
  // UnreadAttentionService prefixes the window/tab title with "(N)" + posts a system notification
  // when a durable content head advances while the window is unfocused. Covers PC desktop + browser. Eagerly
  // constructed so the focus listener + SSE subscription are live for the whole session.
  private readonly attention = inject(UnreadAttentionService);
  // BackgroundSyncService owns the Android 6-hour keep-alive poller preference. Eagerly constructed
  // so the stored preference (read from Kotlin SomsSecureStore via the bridge) is reflected into the
  // signal + re-applied to the WorkManager schedule at every boot. A no-op off-Android.
  private readonly bgSync = inject(BackgroundSyncService);
  // Navigation captures the cold-load URL during service construction, before
  // its mirror runs, even when session initialization creates it before this root.
  private readonly nav = inject(NavStateMachineService);
  // Read-only client bootstrap probe for an already configured app.
  // Eagerly constructed; its check() is fired after the first paint below.
  private readonly clientCompat = inject(ClientCompatService);
  // RouteService: opens the once-per-launch shell-incompatibility dialog when the probe finds the
  // backend is too new for this shell.
  private readonly route = inject(RouteService);
  private readonly applicationRef = inject(ApplicationRef);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly config = inject(ConfigService);
  private readonly notificationPermission = inject(
    NotificationPermissionService,
  );
  // CallEventService: routes CALL_EVENT SSE frames + the native __SOMS_CALL_EVENT__ snapshot push into the
  // callState signal. Eagerly constructed so an incoming ring (which can arrive at any time) is never
  // missed — it subscribes in its constructor + installs the native snapshot hook.
  private readonly callEvents = inject(CallEventService);
  // CallOverlayService mounts CallScreenComponent as a body-level CDK overlay (sibling of <app-root>) +
  // toggles the html.in-video-call transparency treatment on video calls, so the native remote video shows
  // through the transparent chrome. Eagerly constructed so its callState effect is live for the whole
  // session (an incoming ring can arrive at any time) — cf. the qr-scanning overlay architecture.
  private readonly callOverlay = inject(CallOverlayService);
  private readonly callPresentation = inject(CallPresentationService);
  private readonly appBack = inject(AppBackDispatcherService);
  // Guards the incompatibility prompt to once per app session (re-armed only by a fresh app launch).
  private incompatiblePromptShown = false;
  private nativeShareDialogId: string | null = null;
  constructor() {
    effect(() => {
      const kind = this.startup.databaseFailure();
      if (!kind || this.databaseDialogOpen) return;
      this.databaseDialogOpen = true;
      // Keep Angular's opaque launch surface behind the CDK recovery dialog.
      // Dismissing native presentation here does not admit routed business UI.
      void finishNativeLaunch().catch((error) => this.failStartup(error));
      this.dialog
        .open(DatabaseInitDialogComponent, {
          data: kind,
          disableClose: true,
          autoFocus: 'first-tabbable',
        })
        .afterClosed()
        .subscribe((choice: 'rebuild' | 'exit' | undefined) => {
          this.databaseDialogOpen = false;
          this.startup.answerDatabase(
            choice === 'rebuild' ? 'rebuild' : 'exit',
          );
        });
    });
    // App-shell fallback below temporary AppBackDispatcher handlers: minimize a foreground call, peel one
    // nav layer, then finish the Activity at the app root. Predictive commit reaches the same fixed entry.
    if (isTauri() && isAndroid()) {
      this.appBack.setFallback(() => {
        if (
          this.callEvents.callState().phase !== 'idle' &&
          !this.callPresentation.minimized()
        ) {
          this.callPresentation.minimize();
          return;
        }
        if (!this.nav.back()) window.SomsBack?.exit();
      });
    }
    this.push.init();
    effect(() => {
      const payload = this.nativeShare.pending();
      const claimedId = this.nativeShare.draft()?.id;
      if (
        !payload ||
        !this.auth.loggedIn() ||
        payload.id === claimedId ||
        this.nativeShareDialogId === payload.id
      )
        return;

      this.nativeShareDialogId = payload.id;
      this.route.popupDlg(
        PopupType.FORWARD,
        {
          kind: 'NATIVE_SHARE',
          sharedText: payload.text,
        },
        async (result) => {
          this.nativeShareDialogId = null;
          if (result?.threadIds.length && result.nativeShare) {
            this.nativeShare.claimRecipients(payload, result.threadIds);
            const sent = await this.sendNativeShare(
              result.threadIds,
              result.nativeShare,
            );
            if (sent > 0) this.nativeShare.acknowledge(payload.id);
            if (sent === result.threadIds.length) {
              this.toast.info(
                this.transloco.translate('forward.sent', { count: sent }),
              );
            } else {
              this.toast.warn(
                sent > 0
                  ? this.transloco.translate('forward.partiallySent', {
                      sent,
                      total: result.threadIds.length,
                    })
                  : this.transloco.translate('forward.sendFailed'),
              );
            }
          } else {
            this.nativeShare.acknowledge(payload.id);
          }
        },
      );
    });
    void this.webPush.init();
    // A root render is not route readiness: asynchronous guards can still leave its outlet empty.
    afterNextRender(() => {
      void this.clientCompat.check().then(() => this.maybePromptIncompatible());
      void this.finishNativeSplashWhenReady().catch((error) =>
        this.failStartup(error),
      );
    });
  }

  private async sendNativeShare(
    threadIds: readonly number[],
    delivery:
      | { readonly kind: 'link'; readonly generationId: string }
      | { readonly kind: 'text'; readonly text: string },
  ): Promise<number> {
    let sent = 0;
    for (const [index, threadId] of threadIds.entries()) {
      try {
        const response = await firstValueFrom(
          this.messages.sendMessage({
            threadId,
            content:
              delivery.kind === 'link'
                ? delivery.generationId
                : stringifyTextMessageContent({ text: delivery.text }),
            contentType: delivery.kind === 'link' ? 'LINK' : 'PURE_TEXT',
            clientMessageId: uuid(),
            ...(delivery.kind === 'link' && index < threadIds.length - 1
              ? { retainLinkGeneration: true }
              : {}),
          }),
        );
        if (response.code === 0) sent += 1;
      } catch {
        // Continue through the selected destinations and report the aggregate outcome once.
      }
    }
    if (sent === 0) this.nativeShare.releaseDraft();
    return sent;
  }

  /** The consumer clients provide their own contextual actions, except in editable controls where the
   *  native menu remains useful for selection, clipboard and spellcheck actions. */
  @HostListener('document:contextmenu', ['$event'])
  preventNativeContextMenu(event: MouseEvent): void {
    if (
      event.target instanceof Element &&
      event.target.closest('input, textarea, [contenteditable="true"]')
    )
      return;
    event.preventDefault();
  }

  /**
   * Keep native presentation above the first routed frame, including asynchronous config guards.
   * First-run setup must not request remote login configuration from an unconfigured server.
   * Paint waits let DOM updates settle; the native host confirms WebView visual readiness
   * before removing its overlay.
   */
  protected retryStartup(): void {
    window.location.reload();
  }

  private failStartup(error: unknown): void {
    this.startup.fail();
    failNativeLaunch(error);
  }

  private async finishNativeSplashWhenReady(): Promise<void> {
    if (!this.router.navigated) {
      await firstValueFrom(
        this.router.events.pipe(
          filter((event) => event instanceof NavigationEnd),
          take(1),
        ),
      );
    }
    if (this.startup.failed()) return;
    const loggedIn = this.auth.isLoggedIn();
    if (loggedIn) {
      this.startup.setLaunchMode('skeleton');
      this.startup.setStage('interface');
      setLaunchStage('interface');
    } else {
      this.startup.setLaunchMode('brand-intro');
      if (this.router.url.startsWith('/auth/')) {
        this.startup.setStage('config');
        setLaunchStage('config');
        await this.config.ensureLoaded();
      }
      this.startup.setStage('interface');
      setLaunchStage('interface');
    }
    await waitForLaunchPaint(() => this.applicationRef.whenStable());
    if (hasNativeLaunch()) {
      await finishNativeLaunch();
    }
    if (!loggedIn) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 420));
    }
    if (this.startup.failed()) return;
    this.startup.setLaunchMode('ready');
    this.notificationPermission.markLaunchReady();
  }

  /** Surface a once-per-launch dialog when the probe found this shell is incompatible with the backend.
   *  Non-blocking: the user dismisses it and keeps using the cached bundle (the wizard hard-blocked this
   *  at server-setup; this is the soft reminder for an already-logged-in session). */
  private maybePromptIncompatible(): void {
    if (this.incompatiblePromptShown) return;
    const status = this.clientCompat.status();
    if (!status?.incompatible) return;
    this.incompatiblePromptShown = true;
    this.route.popupDlg(PopupType.CLIENT_INCOMPATIBLE, {
      serverVersion: status.serverVersion,
    });
  }
}
