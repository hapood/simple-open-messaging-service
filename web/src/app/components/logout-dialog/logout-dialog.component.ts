import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  OnDestroy,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogRef, type DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { LogoutService } from '../../services/logout.service';
import { AppIconType, IconComponent } from '../icon/icon.component';

/** Delay before offering the local-only escape while remote revocation is still in flight. */
export const LOGOUT_FORCE_ESCAPE_DELAY_MS = 1500;

@Component({
  selector: 'app-logout-dialog',
  imports: [TranslocoPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = phase();
    <div
      class="logout-dialog"
      [class.warning]="current === 'decision'"
      [class.danger]="current === 'confirm' || current === 'interrupted'"
    >
      <div class="header">
        <span class="leading-icon" aria-hidden="true">
          <app-icon
            [type]="icon()"
            [style]="{ width: '22px', height: '22px' }"
          />
        </span>
        <h2 class="title">{{ titleKey() | transloco }}</h2>
      </div>

      <p class="message" [attr.role]="current === 'revoking' ? 'status' : null">
        {{ messageKey() | transloco }}
      </p>

      @if (current === 'confirm') {
        <div class="actions">
          <button
            type="button"
            class="btn btn--secondary"
            (click)="cancel()"
          >
            {{ 'common.cancel' | transloco }}
          </button>
          <button
            type="button"
            class="btn btn--danger"
            (click)="confirm()"
          >
            {{ 'nav.logout' | transloco }}
          </button>
        </div>
      } @else if (current === 'revoking') {
        <div class="actions actions--revoking">
          <div class="revoking-indicator" aria-hidden="true">
            <span class="spinner"></span>
            <span class="revoking-label">{{ 'auth.logoutConfirm.revoking' | transloco }}</span>
          </div>
          @if (showForceLocal()) {
            <button
              type="button"
              class="btn btn--secondary btn--fade-in"
              (click)="forceLocal()"
            >
              {{ 'auth.logoutDecision.localOnly' | transloco }}
            </button>
          }
        </div>
      } @else if (current === 'decision') {
        <div class="actions">
          <button
            type="button"
            class="btn btn--secondary"
            (click)="forceLocal()"
          >
            {{ 'auth.logoutDecision.localOnly' | transloco }}
          </button>
          <button
            type="button"
            class="btn btn--primary"
            (click)="retry()"
          >
            {{ 'auth.logoutDecision.retry' | transloco }}
          </button>
        </div>
      } @else if (current === 'interrupted') {
        <div class="actions">
          <button
            type="button"
            class="btn btn--primary"
            (click)="retry()"
          >
            {{ 'common.retry' | transloco }}
          </button>
        </div>
      }
    </div>
  `,
  styles: `
    .logout-dialog {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      justify-content: center;
      min-height: 100%;
      box-sizing: border-box;
      padding: 20px 24px;
      text-align: left;
    }

    .header {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      margin: 0 0 8px;
    }

    .leading-icon {
      flex: 0 0 22px;
      width: 22px;
      height: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--app-action-primary);
    }

    .logout-dialog.warning .leading-icon {
      color: var(--app-warning);
    }

    .logout-dialog.danger .leading-icon {
      color: var(--app-danger);
    }

    .title {
      margin: 0;
      min-width: 0;
      font-size: 17px;
      font-weight: 600;
      line-height: 24px;
      color: var(--app-text);
    }

    .message {
      margin: 0 0 20px;
      padding-left: 32px;
      font-size: 14px;
      line-height: 20px;
      color: var(--app-text-muted);
      white-space: normal;
      word-break: break-word;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      width: 100%;
      min-height: 36px;
    }

    .actions--revoking {
      justify-content: space-between;
      padding-left: 32px;
      box-sizing: border-box;
    }

    .revoking-indicator {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      height: 36px;
      color: var(--app-text-muted);
      font-size: 13px;
      line-height: 20px;
    }

    .revoking-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .spinner {
      box-sizing: border-box;
      flex: 0 0 16px;
      width: 16px;
      height: 16px;
      border: 2px solid var(--app-border-strong);
      border-top-color: var(--app-action-primary);
      border-radius: 50%;
      animation: logout-spin 720ms linear infinite;
    }

    .btn {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 72px;
      height: 36px;
      padding: 0 16px;
      border-radius: var(--app-radius-pill, 9999px);
      font-family: inherit;
      font-size: 14px;
      font-weight: 500;
      line-height: 20px;
      cursor: pointer;
      transition:
        background-color var(--app-motion-fast, 140ms) ease,
        border-color var(--app-motion-fast, 140ms) ease,
        opacity var(--app-motion-fast, 140ms) ease;
    }

    .btn--secondary {
      border: 1px solid var(--app-border-strong);
      background: transparent;
      color: var(--app-text-muted);
    }

    .btn--secondary:hover {
      background: var(--app-hover);
      color: var(--app-text);
    }

    .btn--primary {
      border: 1px solid transparent;
      background: var(--app-action-primary);
      color: var(--app-on-action-primary);
    }

    .btn--primary:hover {
      background: var(--app-action-primary-hover);
    }

    .btn--danger {
      border: 1px solid transparent;
      background: var(--app-danger);
      color: #ffffff;
    }

    .btn--danger:hover {
      background: color-mix(in srgb, var(--app-danger) 88%, #000000);
    }

    .btn--fade-in {
      animation: logout-btn-fade 160ms cubic-bezier(0.2, 0, 0, 1);
    }

    @media (prefers-reduced-motion: reduce) {
      .spinner,
      .btn--fade-in {
        animation: none;
      }
      .btn {
        transition: none;
      }
    }

    @keyframes logout-spin {
      to {
        transform: rotate(360deg);
      }
    }

    @keyframes logout-btn-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }
  `,
})
export class LogoutDialogComponent implements DialogLifecycle, OnDestroy {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
    singleton: true,
  };

  protected readonly ref = inject(DialogRef);
  private readonly logoutService = inject(LogoutService);

  protected readonly phase = this.logoutService.phase;
  protected readonly showForceLocal = signal(false);
  private escapeTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly icon = computed(() =>
    this.phase() === 'confirm' || this.phase() === 'revoking'
      ? AppIconType.LOG_OUT
      : AppIconType.ERROR_OUTLINE,
  );

  protected readonly titleKey = computed(() => {
    switch (this.phase()) {
      case 'decision':
        return 'auth.logoutDecision.title';
      case 'interrupted':
        return 'auth.logoutDecision.interrupted';
      default:
        return 'auth.logoutConfirm.title';
    }
  });

  protected readonly messageKey = computed(() => {
    switch (this.phase()) {
      case 'decision':
        return this.logoutService.outcome()?.status === 'timedOut'
          ? 'auth.logoutDecision.timeout'
          : 'auth.logoutDecision.failed';
      case 'interrupted':
        return 'auth.logoutDecision.incomplete';
      default:
        return 'auth.logoutConfirm.message';
    }
  });

  constructor() {
    effect(() => {
      const current = this.phase();
      this.clearEscapeTimer();
      if (current !== 'revoking') {
        this.showForceLocal.set(false);
        return;
      }
      this.showForceLocal.set(false);
      this.escapeTimer = setTimeout(() => {
        this.escapeTimer = null;
        if (this.phase() === 'revoking') {
          this.showForceLocal.set(true);
        }
      }, LOGOUT_FORCE_ESCAPE_DELAY_MS);
    });
  }

  ngOnDestroy(): void {
    this.clearEscapeTimer();
  }

  protected cancel(): void {
    if (this.phase() === 'confirm') {
      this.logoutService.cancelConfirm();
    }
  }

  protected confirm(): void {
    this.logoutService.confirmLogout();
  }

  protected forceLocal(): void {
    this.logoutService.chooseLocalOnly();
  }

  protected retry(): void {
    this.logoutService.chooseRetry();
  }

  requestBack(): void {
    // Only the pre-revocation confirmation stage is dismissible; once logout starts,
    // an explicit user decision is required before credentials are retained or cleared.
    if (this.phase() === 'confirm') {
      this.logoutService.cancelConfirm();
    }
  }

  private clearEscapeTimer(): void {
    if (this.escapeTimer !== null) {
      clearTimeout(this.escapeTimer);
      this.escapeTimer = null;
    }
  }
}
