import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { GlobalDialogController } from '../../services/dialog-controller';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import dayjs from 'dayjs';
import { EMPTY, Subject, catchError, defer, firstValueFrom, forkJoin, switchMap } from 'rxjs';
import { DialogRef } from '../../services/dialog-lifecycle';
import { abortWork } from '../../services/session/abort-work';
import {
  AuthService,
  type AutoTerminateDays,
  type SessionClient,
  type SessionInfo,
} from '../../services/auth.service';
import { PopupType } from '../../services/dialog-contracts';
import { DialogService } from '../../services/dialog.service';
import { LanguageService } from '../../services/language.service';
import { QrScannerService } from '../../services/qr-scanner.service';
import { PLATFORM } from '../../services/platform-bridge';
import { ToastService } from '../../services/toast.service';
import { AsyncStateComponent } from '../async-state/async-state.component';
import { AppIconType, IconComponent } from '../icon/icon.component';
import { SessionDetailsDialogComponent } from './session-details-dialog.component';

/**
 * Settings → Devices sub-page: the "where am I logged in" list (industry-standard session management —
 * one Telegram/GitHub-style surface, shared by web + desktop + the Android WebView app).
 *
 * Each row shows the device label, a client badge (Android/Web/Desktop — or a "This device" tag for the
 * requesting session, server-stamped via `isCurrent`), the user agent, the sign-in + last-active times,
 * the IP, and the expiry (no-expiry app tokens read "No expiry"). Non-current rows have a Revoke action;
 * a "sign out everywhere else" action revokes every other session in one shot. Both confirm first.
 *
 * Body-only: the host (mobile aside or desktop dialog) provides the panel shell + header. All vertical
 * metrics are integer px (project rule).
 */
@Component({
  selector: 'app-settings-devices',
  imports: [
    MatButtonModule,
    MatProgressSpinnerModule,
    MatCardModule,
    MatSelectModule,
    IconComponent,
    TranslocoPipe,
    AsyncStateComponent,
  ],
  templateUrl: './settings-devices.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './settings-devices.component.scss',
})
export class SettingsDevicesComponent implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly route = inject(DialogService);
  private readonly qrScanner = inject(QrScannerService);
  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService);
  private readonly toastService = inject(ToastService);
  private readonly dialogs = inject(GlobalDialogController);
  private readonly destroyRef = inject(DestroyRef);

  readonly AppIconType = AppIconType;
  protected readonly canLinkDevice = inject(PLATFORM).kind === 'android';
  readonly list = signal<SessionInfo[]>([]);
  readonly loading = signal(true);
  readonly loadError = signal(false);
  readonly savingDays = signal<AutoTerminateDays | null>(null);
  readonly autoTerminateDays = signal<AutoTerminateDays | null>(null);
  readonly autoTerminateOptions: readonly AutoTerminateDays[] = [
    7, 30, 90, 180, 365,
  ];
  private readonly dialogRef = inject(DialogRef);
  private readonly reloads = new Subject<void>();

  constructor() {
    this.reloads.pipe(
      switchMap(() => defer(() => {
        this.loading.set(true);
        this.loadError.set(false);
        return forkJoin({
          sessions: this.auth.getSessions(),
          settings: this.auth.getSessionSettings(),
        });
      }).pipe(
        catchError(() => {
          this.loading.set(false);
          this.loadError.set(true);
          return EMPTY;
        }),
      )),
      abortWork(this.dialogRef.signal),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: ({ sessions, settings }) => {
        this.loading.set(false);
        if (sessions.code === 0 && settings.code === 0 && settings.data) {
          this.list.set(sessions.data ?? []);
          this.autoTerminateDays.set(settings.data.autoTerminateDays);
        } else {
          this.loadError.set(true);
        }
      },
      // Parent work invalidation terminates this consumer without displaying a
      // request failure in a window that remains open with invalidated work.
      error: () => this.loading.set(false),
    });
  }

  /** Count of sessions other than the current one — drives the "sign out everywhere else" affordance. */
  readonly othersCount = computed(
    () => this.list().filter((s) => !s.isCurrent).length,
  );
  readonly currentSessions = computed(() =>
    this.list().filter((s) => s.isCurrent),
  );
  readonly otherSessions = computed(() =>
    this.list().filter((s) => !s.isCurrent),
  );

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.reloads.next();
  }

  setAutoTerminateDays(days: AutoTerminateDays): void {
    if (this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
    if (this.savingDays() !== null || days === this.autoTerminateDays()) return;
    this.savingDays.set(days);
    this.auth
      .setSessionAutoTerminateDays(days)
      .pipe(abortWork(this.dialogRef.signal), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.savingDays.set(null);
          if (res.code === 0) this.load();
          else this.toast('session.autoTerminateSaveFailed');
        },
        error: () => {
          this.savingDays.set(null);
          if (!this.dialogRef.signal.aborted) this.toast('session.autoTerminateSaveFailed');
        },
      });
  }

  autoTerminateLabel(days: AutoTerminateDays): string {
    return this.transloco.translate(`session.autoTerminate${days}`);
  }

  /** Localized client badge label (re-renders on a language switch). */
  clientLabel(c: SessionClient): string {
    void this.language.lang();
    const key =
      c === 'app'
        ? 'session.clientApp'
        : c === 'desktop'
          ? 'session.clientDesktop'
          : 'session.clientWeb';
    return this.transloco.translate(key);
  }

  /** Device label: "This device" for the current session, the reported name, or "Unknown device". */
  deviceLabel(s: SessionInfo): string {
    void this.language.lang();
    if (s.isCurrent) return this.transloco.translate('common.thisDevice');
    return s.device || this.transloco.translate('common.unknownDevice');
  }

  /** Date/time formatted via dayjs in the app language locale (set globally by LanguageService). */
  fmt(ts: number): string {
    this.language.lang();
    return dayjs(ts).format('YYYY-MM-DD HH:mm');
  }

  /** Expiry line: "No expiry" for no-expiry app tokens, else the formatted deadline. */
  expiresLabel(s: SessionInfo): string {
    void this.language.lang();
    return s.expiresAt === null
      ? this.transloco.translate('session.neverExpires')
      : this.fmt(s.expiresAt);
  }

  /** Best-effort location IP: prefer the most recent (lastSeenIp), fall back to the sign-in IP. */
  location(s: SessionInfo): string {
    return s.lastSeenIp || s.ip || '-';
  }

  showDetails(s: SessionInfo): void {
    this.dialogs.openEntry({
      component: SessionDetailsDialogComponent,
      inputs: { data: {
        device: this.deviceLabel(s),
        client: this.clientLabel(s.client),
        userAgent: s.userAgent,
        ip: this.location(s),
        signedIn: this.fmt(s.createdAt),
        lastActive: this.fmt(s.lastSeenAt),
        expires: this.expiresLabel(s),
        isCurrent: s.isCurrent,
      } },
    });
  }

  /** Revoke one session (confirm first). Ownership is verified server-side; on success the list reloads. */
  revoke(s: SessionInfo): void {
    this.route.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.LOG_OUT,
        titleKey: 'session.revoke',
        messageKey: 'session.revokeConfirm',
        messageParams: { device: this.deviceLabel(s) },
        confirmKey: 'session.revoke',
        secondaryKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action !== 'confirm') return;
        if (this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
        this.auth.revokeSession(s.id).pipe(
          abortWork(this.dialogRef.signal),
          takeUntilDestroyed(this.destroyRef),
        ).subscribe({
          next: (response) => {
            if (response.code === 0) this.load();
            else this.toast('session.revokeFailed');
          },
          error: () => {
            if (!this.dialogRef.signal.aborted) this.toast('session.revokeFailed');
          },
        });
      },
    );
  }

  /** Revoke every session except the current one (confirm first). Issued in parallel; reloads on done. */
  terminateOthers(): void {
    const others = this.list().filter((s) => !s.isCurrent);
    if (others.length === 0) return;
    this.route.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.LOG_OUT,
        titleKey: 'session.terminateOthersShort',
        messageKey: 'session.terminateOthersConfirm',
        messageParams: { count: others.length },
        confirmKey: 'session.terminateOthers',
        secondaryKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action !== 'confirm') return;
        if (this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
        forkJoin(others.map((o) => this.auth.revokeSession(o.id))).pipe(
          abortWork(this.dialogRef.signal),
          takeUntilDestroyed(this.destroyRef),
        ).subscribe({
          next: (responses) => {
            if (responses.some(response => response.code !== 0)) this.toast('session.revokeFailed');
            this.load();
          },
          error: () => {
            if (!this.dialogRef.signal.aborted) this.toast('session.revokeFailed');
          },
        });
      },
    );
  }

  /** Android-only: authorize sign-in on another device by scanning its QR (the phone side of QR sign-in).
   *  Two-step, mirroring Telegram's "Link Desktop Device": scan the desktop's QR token → mark it scanned
   *  (the desktop shows "confirm on your phone") → confirm → the desktop's next poll receives its 2-week
   *  session. The Android host gates the whole flow; the scanner (plugin + Angular overlay UI) is
   *  lazy-loaded by QrScannerService so the browser/desktop bundle never loads it. */
  async linkDevice(): Promise<void> {
    if (!this.canLinkDevice || this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
    // TODO: Replace the shared scanner Promise with the native scanner capability's
    // consumer lifetime. Dropping this result does not release its camera resources.
    // The scanner overlay resolves with the decoded QR content, or `null` on a benign cancel (Cancel /
    // hardware back / Esc — kept silent). It rejects only on a real failure: camera permission denied, the
    // ML Kit recognition model failing to load (no Google Play Services), a capability rejection, or the
    // lazy chunk failing to load. Surface those — toast + console.error, so they also land in edge://inspect
    // / adb logcat — instead of eating them (which previously made the button look dead).
    let content: string | null;
    try {
      content = await this.qrScanner.open();
    } catch (err) {
      if (this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
      console.error('[linkDevice] barcode scan failed:', err);
      this.toast('session.linkDeviceFailed');
      return;
    }
    if (!content || this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
    // Step 1 — mark scanned so the desktop flips to "confirm on your phone".
    let scanCode: number;
    try {
      const scanRes = await firstValueFrom(this.auth.qrScan(content).pipe(
        abortWork(this.dialogRef.signal),
        takeUntilDestroyed(this.destroyRef),
      ));
      scanCode = scanRes.code;
    } catch {
      if (!this.destroyRef.destroyed && !this.dialogRef.signal.aborted) this.toast('session.linkDeviceFailed');
      return;
    }
    if (this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
    if (scanCode !== 0) {
      this.toast('session.linkDeviceFailed');
      return;
    }
    // Step 2 — confirm: authorize the sign-in (the desktop's next poll mints its session).
    this.route.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.DEVICES,
        titleKey: 'session.linkDevice',
        messageKey: 'session.linkDeviceConfirm',
        messageParams: {},
        confirmKey: 'session.linkDeviceAuthorize',
        secondaryKey: 'common.cancel',
        danger: false,
      },
      (result) => {
        if (result?.action !== 'confirm') return;
        if (this.destroyRef.destroyed || this.dialogRef.signal.aborted) return;
        this.auth.qrConfirm(content).pipe(
          abortWork(this.dialogRef.signal),
          takeUntilDestroyed(this.destroyRef),
        ).subscribe({
          next: (res) =>
            this.toast(
              res.code === 0
                ? 'session.linkDeviceSuccess'
                : 'session.linkDeviceFailed',
            ),
          error: () => {
            if (!this.dialogRef.signal.aborted) this.toast('session.linkDeviceFailed');
          },
        });
      },
    );
  }

  private toast(key: string): void {
    this.toastService.warn(this.transloco.translate(key), {
      duration: 3000,
    });
  }
}
