import { A11yModule } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  HostListener,
  inject,
  input,
  isDevMode,
  OnInit,
  output,
  signal,
  ViewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DialogRef } from '../../services/dialog-lifecycle';
import { abortWork } from '../../services/session/abort-work';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslocoModule } from '@jsverse/transloco';
import {
  catchError,
  defer,
  EMPTY,
  exhaustMap,
  finalize,
  Observable,
  of,
  Subject,
  switchMap,
  take,
  takeUntil,
} from 'rxjs';
import { BrandLogoComponent } from '../../components/brand-logo/brand-logo.component';
import { MaterialDialogComponent } from '../../components/material-dialog/material-dialog.component';
import { AuthViewportDirective } from '../../directives/auth-viewport.directive';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import {
  AppNavigationService,
  RoutePage,
} from '../../services/app-navigation.service';
import { ConfigService } from '../../services/config.service';
import { PushService } from '../../services/push.service';
import type { FirebaseClientConfigPayload } from '../../services/push/firebase-client-config';
import { PLATFORM } from '../../services/platform-bridge';
import { canonicalOrigin } from '../../services/origin/server-origin';
import {
  commitServerSetup,
  prepareServerSetup,
} from '../../services/server-setup';

/** Server setup phases. The frontend always comes from the installed app package. */
type Phase = 'form' | 'compat' | 'done';

/** Alternate endpoints are accepted only from the server's bootstrap configuration. */
export function resolveOriginSelection(
  reachable: string,
  advertisedPrimary?: string | null,
  advertisedLan?: string | null,
): { primary: string; lan: string | null; confirmPair: boolean } {
  const entered = canonicalOrigin(reachable);
  const primary = advertisedPrimary ? canonicalOrigin(advertisedPrimary) : null;
  const lan = advertisedLan ? canonicalOrigin(advertisedLan) : null;
  const selectedPrimary = primary ?? entered;
  const selectedLan = lan && lan !== selectedPrimary ? lan : null;
  return {
    primary: selectedPrimary,
    lan: selectedLan,
    confirmPair: selectedLan !== null,
  };
}

/** Normalize entered server address: trim, default to https:// if scheme is missing, and strip trailing slashes. */
export function normalizeServerUrl(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) return '';
  // Preserve explicit schemes for validation instead of turning ftp://host into https://ftp://host.
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  return canonicalOrigin(trimmed);
}

/** Check if normalized origin is a syntactically valid HTTP/HTTPS URL with host. */
export function isValidServerUrl(url: string): boolean {
  if (/[\s\\]/.test(url) || !/^https?:\/\/[^/]/i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return Boolean(
      parsed.hostname &&
        /^https?:$/i.test(parsed.protocol) &&
        !parsed.username &&
        !parsed.password &&
        parsed.pathname === '/' &&
        !parsed.search &&
        !parsed.hash,
    );
  } catch {
    return false;
  }
}

/** True when the URL explicitly starts with http://. */
export function isExplicitHttp(origin: string): boolean {
  return /^http:\/\//i.test(origin.trim());
}

/**
 * Shared backend-config surface. First run is mounted by the guarded `/config` startup state as a required,
 * non-dismissible modal over an empty background; an existing configuration opens the same component in
 * a page-owned auth-flow dialog without changing routes. On save it fetches public client config,
 * validates HTTPS certificates, persists the origin, and redirects to login. The SPA is embedded
 * in the installed app package and never downloaded from the server.
 * No `handoff_to_spa` / window swap (one window, one origin).
 *
 * One serialized RxJS flow per component instance: submit → verify (cancellable) →
 * optional pair confirmation → commit (never cancelled). Rust rejects overlapping
 * login/configuration operations with an error; nothing is queued here.
 *
 * Interprets configuration-local Back while active. Embedded dismissal belongs
 * to its opening page; page-root Back delegates to application navigation policy.
 * TODO: Migrate embedded confirmations and this temporary Back registration to
 * actual page-owned DialogRefs without replacing the opening page's stack.
 */
@Component({
  selector: 'app-server-config-page',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    A11yModule,
    TranslocoModule,
    BrandLogoComponent,
    MaterialDialogComponent,
    AuthViewportDirective,
  ],
  templateUrl: './server-config-page.component.html',
  styleUrl: './server-config-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServerConfigPageComponent implements OnInit {
  private readonly platform = inject(PLATFORM);
  /** Dialog mode is used when editing an existing configuration from an auth page. */
  readonly dialog = input(false);
  /** Dialog-only dismissal event. First-run route mode never emits it. */
  readonly closed = output<void>();
  private readonly route = inject(AppNavigationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly config = inject(ConfigService);
  private readonly push = inject(PushService);
  private readonly appBack = inject(AppBackDispatcherService);
  /** The most recent /client/compat firebaseConfig probed for the origin being connected — applied to native
   *  in commit (Android: re-inits FirebaseApp). */
  private firebaseConfig: FirebaseClientConfigPayload | null = null;
  private unregisterBack?: () => void;
  private readonly submits = new Subject<string>();
  /** Ends the cancellable verification part of the active flow (dismissal / back). */
  private readonly dismissVerify = new Subject<void>();
  /** Resolves the advertised-pair confirmation with the user's decision. */
  private readonly pairDecision = new Subject<boolean>();
  private readonly dialogRef = inject(DialogRef, { optional: true });
  readonly saving = signal(false);
  @ViewChild('serverInput') private serverInput?: ElementRef<HTMLInputElement>;

  readonly url = new FormControl(canonicalOrigin(this.platform.origin.apiOrigin()), {
    nonNullable: true,
    // Schemeless input (e.g. "soms.example.com") is accepted and normalized to https:// on submit.
    validators: [Validators.required],
  });
  /** Pending second-server confirmation. The second endpoint is server-advertised configuration, never a
   *  user-authored field: showing the exact address and asking for consent avoids both jargon and typos. */
  readonly autoFill = signal<{
    primary: string;
    lan: string | null;
    reachable: string;
  } | null>(null);
  /** Pending HTTP security confirmation when an unencrypted connection is attempted. */
  readonly confirmHttp = signal<string | null>(null);
  readonly phase = signal<Phase>('form');
  /** The live origin value the insecure-warning reacts to (separate from the control so the warning can
   *  show before the control is considered touched). */
  readonly origin = signal(canonicalOrigin(this.platform.origin.apiOrigin()));
  /** Whether the visible top-left back button shows (reconfigure only — a backend is already configured,
   *  so there is a login page to return to). First-run hides it (system Back exits the Activity).
   *  Authoritative: queries Rust's `is_origin_configured` (the persisted file), NOT the secureStore-seeded
   *  signal — the two can drift on a device that configured via an older build, which would wrongly show
   *  the back button on a true first-run. */
  readonly isReconfigure = signal(false);
  readonly canGoBack = computed(() => this.dialog() || this.isReconfigure());
  readonly busy = computed(() => this.phase() !== 'form' || this.saving());
  readonly titleKey = computed(() =>
    this.dialog() || this.isReconfigure()
      ? 'serverConfig.reconfigureTitle'
      : 'serverConfig.firstRunTitle',
  );
  readonly introKey = computed(() =>
    this.dialog() || this.isReconfigure()
      ? 'serverConfig.reconfigureHint'
      : 'serverConfig.firstRunHint',
  );
  readonly actionKey = computed(() =>
    this.dialog() || this.isReconfigure()
      ? 'serverConfig.switchServer'
      : 'serverConfig.connectContinue',
  );
  readonly errorKey = signal<string | null>(null);
  readonly errorDetail = signal('');

  canSubmit(): boolean {
    return this.url.value.trim().length > 0;
  }
  readonly insecure = computed(() => isExplicitHttp(this.origin()));
  private readonly progressByPhase: Record<Phase, number> = {
    form: 0,
    compat: 40,
    done: 100,
  };
  readonly progress = computed(() => this.progressByPhase[this.phase()]);
  readonly progressMode = computed<'determinate'>(() => 'determinate');
  /** transloco key for the current step label (empty when on the form). */
  readonly stepKey = computed(() => {
    switch (this.phase()) {
      case 'compat':
        return 'serverConfig.stepCompat';
      case 'done':
        return 'serverConfig.stepDone';
      default:
        return '';
    }
  });

  constructor() {
    this.url.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((v) => {
      this.origin.set(v);
      this.errorKey.set(null);
      this.errorDetail.set('');
    });
    // Ignore duplicate submits while a flow is active; do not queue them.
    const submissions = this.submits
      .pipe(
        exhaustMap((origin) =>
          this.flow(origin).pipe(
            catchError((e) => {
              this.fail(e);
              return EMPTY;
            }),
          ),
        ),
      );
    // Embedded dialog business cancellation and Angular resource teardown are
    // distinct. Never maintain a second destroyed flag or completion Subject.
    const admitted = this.dialogRef
      ? submissions.pipe(abortWork(this.dialogRef.signal))
      : submissions;
    admitted.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        error: (error) => {
          if (!this.dialogRef?.signal.aborted) this.fail(error);
        },
      });
    this.destroyRef.onDestroy(() => {
      this.unregisterBack?.();
      this.cancelPendingVerification();
    });
  }

  ngOnInit(): void {
    // Inputs are available here. Dialog mode is always a reconfiguration flow; route mode asks native
    // storage so the same component can distinguish first run from a legacy direct /config visit.
    if (this.dialog()) {
      this.isReconfigure.set(true);
    } else {
      // Teardown releases this consumer; the native query itself is read-only.
      defer(() => this.platform.origin.isConfigured()).pipe(
        takeUntilDestroyed(this.destroyRef),
      ).subscribe({
        next: configured => this.isReconfigure.set(configured),
        error: error => this.fail(error),
      });
    }
    this.installBackHandler();
  }

  /** Run the connect steps. Bound to the form's NATIVE `submit` event (this component imports only
   *  ReactiveFormsModule, so no `NgForm` attaches and `(ngSubmit)` would be a dead binding; a
   *  `type="submit"` button would otherwise trigger a native GET reload, swallowing every error).
   *  `preventDefault()` stops that so the submit runs; any failure is surfaced as a transient toast and
   *  the form stays mounted for an edit-and-retry (no reflow). */
  save(event?: Event): void {
    event?.preventDefault();
    if (this.dialogRef?.signal.aborted) return;
    // A connect flow is in flight OR a modal is up — ignore re-submits (Enter) that would race it.
    if (this.busy() || this.autoFill() || this.confirmHttp()) return;
    if (!this.canSubmit()) {
      this.url.markAsTouched();
      queueMicrotask(() => this.serverInput?.nativeElement.focus());
      return;
    }
    const raw = this.url.value.trim();
    const normalized = normalizeServerUrl(raw);
    if (!isValidServerUrl(normalized)) {
      this.errorKey.set('serverConfig.urlInvalidDetailed');
      this.errorDetail.set('');
      this.url.markAsTouched();
      queueMicrotask(() => this.serverInput?.nativeElement.focus());
      return;
    }

    if (isExplicitHttp(normalized)) {
      this.confirmHttp.set(normalized);
      return;
    }

    this.commitSubmit(normalized);
  }

  declineHttp(): void {
    this.confirmHttp.set(null);
    queueMicrotask(() => this.serverInput?.nativeElement.focus());
  }

  proceedHttp(): void {
    const target = this.confirmHttp();
    this.confirmHttp.set(null);
    if (target) {
      this.commitSubmit(target);
    }
  }

  private commitSubmit(target: string): void {
    if (this.dialogRef?.signal.aborted) return;
    this.url.setValue(target);
    this.errorKey.set(null);
    this.errorDetail.set('');
    this.submits.next(target);
  }

  /** verify → (pair confirmation) → commit. Verification is cancellable; commit is not. */
  private flow(origin: string): Observable<unknown> {
    this.phase.set('compat');
    const capability = this.platform.origin;
    return prepareServerSetup(capability, origin, (probe) => {
      // The new server may publish a different Firebase project; apply it after commit.
      this.firebaseConfig = probe.firebaseConfig ?? null;
      const selection = resolveOriginSelection(
        origin,
        probe.primaryOrigin,
        probe.lanOrigin,
      );
      if (selection.confirmPair && selection.lan) {
        this.phase.set('form');
        this.autoFill.set({
          primary: selection.primary,
          lan: selection.lan,
          reachable: origin,
        });
        return this.pairDecision.pipe(take(1));
      }
      return of(true);
    }).pipe(
      takeUntil(this.dismissVerify),
      // ── commit point: from here the save runs to completion and cannot be dismissed ──
      switchMap(({ id, useAdvertised }) => {
        this.saving.set(true);
        return commitServerSetup(capability, id, useAdvertised);
      }),
      finalize(() => this.saving.set(false)),
      switchMap((result) => {
        const { primary, secondary: lan } = result.origins;
        if (isDevMode()) {
          console.info('server-config origins selected', {
            primary,
            secondary: lan,
            active: result.active,
          });
        }
        try {
          this.push.applyFirebaseConfig(this.firebaseConfig);
        } catch (e) {
          console.error('server-config firebase apply failed', e);
        }
        void this.config.reload();
        this.phase.set('done');
        if (isDevMode()) {
          console.info('server-config SPA navigation', {
            route: RoutePage.AUTH_LOGIN,
          });
        }
        if (this.dialog()) {
          this.closed.emit();
          return EMPTY;
        }
        this.route.redirect(RoutePage.AUTH_LOGIN);
        return EMPTY;
      }),
    );
  }

  /** Modal confirm → commit the auto-filled pair. */
  confirmAutoFill(): void {
    if (!this.autoFill()) return;
    this.autoFill.set(null);
    this.pairDecision.next(true);
  }

  /** Keep only the endpoint that was just probed when the user declines the advertised pair. */
  declineAutoFill(): void {
    if (!this.autoFill()) return;
    this.autoFill.set(null);
    this.pairDecision.next(false);
  }

  private cancelPendingVerification(): void {
    if (!this.saving()) this.dismissVerify.next();
  }

  /** Handle only keys bubbling from this surface. A document listener also runs
   * for inert lower windows and can dismiss configuration beneath another dlg.
   * System Back is separately dispatched through the owning window/page. */
  @HostListener('keydown.escape', ['$event'])
  onEscape(event: Event): void {
    if (
      event.defaultPrevented ||
      this.saving() ||
      (!this.confirmHttp() && !this.autoFill() && !this.dialog())
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (this.confirmHttp()) this.declineHttp();
    else if (this.autoFill()) this.declineAutoFill();
    else this.goBack();
  }

  /** Surface a connection failure as a categorized toast and reset to the form. */
  private fail(e: unknown): void {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('server-config connect failed', msg);
    this.errorKey.set(this.errorKeyFor(e));
    this.errorDetail.set(msg);
    this.phase.set('form');
    queueMicrotask(() => this.serverInput?.nativeElement.focus());
  }

  /** Map the failing step → the matching i18n error key (the step that threw is the current phase). */
  private errorKeyFor(e: unknown): string {
    const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
    // Can't reach the server, or the URL isn't a SOMS backend. The Rust compat probe tags these `address:`
    // so a dead port reports "invalid address", NOT a version mismatch.
    if (msg.includes('address:')) return 'serverConfig.addrErr';
    if (
      msg.includes('compat') ||
      msg.includes('too old') ||
      msg.includes('not compatible')
    ) {
      return 'serverConfig.compatErr';
    }
    if (
      msg.includes('cert') ||
      msg.includes('self-signed') ||
      msg.includes('expired')
    ) {
      return 'serverConfig.certErr';
    }
    return 'serverConfig.connectErr';
  }

  /** Visible top-left back affordance (reconfigure only — hidden on first run). Same effect as the
   *  hardware-back reconfigure branch: return to login. */
  goBack(): void {
    if (this.saving()) return;
    this.cancelPendingVerification();
    if (this.dialog()) this.closed.emit();
    else this.route.redirect(RoutePage.AUTH_LOGIN);
  }

  /** Confirmation closes first; reconfigure replaces with login; first-run root
   * delegates to shared platform policy without issuing an application exit. */
  private installBackHandler(): void {
    // Embedded forms delegate through their owning DialogRef, not a second
    // application-global registration behind the page popup stack.
    if (this.dialog()) return;
    this.unregisterBack = this.appBack.register(() => this.handleBack());
  }

  handleBack(): boolean {
    if (this.saving()) return true;
    if (this.confirmHttp()) {
      this.declineHttp();
      return true;
    }
    if (this.autoFill()) {
      this.declineAutoFill();
      return true;
    }
    if (this.canGoBack()) {
      this.goBack();
      return true;
    }
    this.cancelPendingVerification();
    // No local layer consumed Back. Let the shared ingress apply root policy.
    return false;
  }
}
