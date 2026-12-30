import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  OnDestroy,
  output,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import {
  type LaunchMode,
  SessionStartupService,
  type StartupStage,
} from '../../services/session-startup.service';

/** Total wall-clock duration of the brand-intro lift + slogan reveal transition. */
export const LAUNCH_BRAND_INTRO_MS = 360;

/** Total wall-clock duration of the launch overlay dismissal transition. */
export const LAUNCH_DISMISS_MS = 180;

/** Delay before offering an inline cancel action while connecting to the server during cold start. */
export const LAUNCH_CONFIG_CANCEL_DELAY_MS = 1000;

@Component({
  selector: 'app-launch-overlay',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let recovery = startup.databaseRecovery();
    @let dismissing = mode() === 'ready' && !failed() && !recovery;
    @let lifted = mode() === 'brand-intro' || mode() === 'ready';
    @if (!dismissed() || !dismissing) {
      <div
        class="launch-overlay"
        [class.launch-overlay--intro]="lifted"
        [class.launch-overlay--dismissing]="dismissing"
        [attr.aria-hidden]="dismissing ? 'true' : null"
        role="status"
        aria-live="polite"
      >
        @if (recovery) {
          @let prefix = 'auth.databaseInit.' + recovery.scope + '.';
          <div class="launch-recovery">
            <svg
              class="launch-brand-stage__logo"
              xmlns="http://www.w3.org/2000/svg"
              width="96"
              height="96"
              viewBox="0 0 108 108"
              shape-rendering="geometricPrecision"
              aria-hidden="true"
            >
              <g transform="translate(54 54) scale(1.14) translate(-54 -54)">
                <path
                  fill="#f8f4ec"
                  stroke="#bbaf9f"
                  stroke-width="1.5"
                  d="M54 17 C76 17 93 32 93 52 C93 72 76 86 55 86 C48 86 41 85 35 82 L25 87 L28 76 C20 68 15 61 15 52 C15 32 32 17 54 17 Z"
                />
                <g transform="translate(1 -2)">
                  <path
                    d="M34 68 V40 L54 57 L74 40 V68"
                    fill="none"
                    stroke="#19212a"
                    stroke-width="8"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                  <g fill="#19212a">
                    <circle cx="34" cy="40" r="6.5" />
                    <circle cx="34" cy="68" r="6.5" />
                    <circle cx="74" cy="40" r="6.5" />
                    <circle cx="74" cy="68" r="6.5" />
                  </g>
                  <circle cx="54" cy="57" r="7" fill="#f04b3a" />
                </g>
              </g>
            </svg>
            <section class="launch-recovery__content">
              @if (startup.databaseFailure(); as kind) {
                <h2>
                  {{
                    prefix + (recovery.retry ? 'failed' : 'title') | transloco
                  }}
                </h2>
                <p>{{ 'auth.databaseInit.' + kind | transloco }}</p>
                <p>{{ prefix + 'impact' | transloco }}</p>
                <div class="launch-recovery__actions">
                  <button
                    type="button"
                    class="launch-overlay__retry"
                    (click)="startup.answerDatabase('exit')"
                  >
                    {{ 'auth.databaseInit.exit' | transloco }}
                  </button>
                  <button
                    type="button"
                    class="launch-overlay__retry launch-recovery__confirm"
                    (click)="startup.answerDatabase('rebuild')"
                  >
                    {{
                      (recovery.retry
                        ? 'auth.databaseInit.retry'
                        : prefix + 'action'
                      ) | transloco
                    }}
                  </button>
                </div>
              } @else {
                <p>{{ prefix + 'progress' | transloco }}</p>
              }
            </section>
          </div>
        } @else {
          <div class="launch-brand-stage">
            <span class="launch-brand-stage__logo-motion"
              [class.launch-brand-stage__logo-motion--lifted]="lifted"
            >
              <svg
                class="launch-brand-stage__logo"
                [class.launch-brand-stage__logo--breathing]="
                  !failed() && !dismissing
                "
                xmlns="http://www.w3.org/2000/svg"
                width="96"
                height="96"
                viewBox="0 0 108 108"
                shape-rendering="geometricPrecision"
                aria-hidden="true"
              >
                <g transform="translate(54 54) scale(1.14) translate(-54 -54)">
                  <path
                    fill="#f8f4ec"
                    stroke="#bbaf9f"
                    stroke-width="1.5"
                    d="M54 17 C76 17 93 32 93 52 C93 72 76 86 55 86 C48 86 41 85 35 82 L25 87 L28 76 C20 68 15 61 15 52 C15 32 32 17 54 17 Z"
                  />
                  <g transform="translate(1 -2)">
                    <path
                      d="M34 68 V40 L54 57 L74 40 V68"
                      fill="none"
                      stroke="#19212a"
                      stroke-width="8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                    <g fill="#19212a">
                      <circle cx="34" cy="40" r="6.5" />
                      <circle cx="34" cy="68" r="6.5" />
                      <circle cx="74" cy="40" r="6.5" />
                      <circle cx="74" cy="68" r="6.5" />
                    </g>
                    <circle
                      class="launch-brand-stage__node"
                      cx="54"
                      cy="57"
                      r="7"
                      fill="#f04b3a"
                    />
                  </g>
                </g>
              </svg>
            </span>
            <div
              class="launch-brand-stage__text"
              [class.launch-brand-stage__text--visible]="lifted"
            >
              <div class="launch-brand-stage__title">
                SOMS<span class="launch-brand-stage__im">.im</span>
              </div>
              <div class="launch-brand-stage__tagline">
                {{ 'splash.tagline' | transloco }}
              </div>
            </div>
          </div>
        }

        @if (!recovery) {
          <div
            class="launch-overlay__footer"
            [class.launch-overlay__footer--visible]="
              lifted || failed() || retryIn() !== null
            "
          >
            @if (failed()) {
              <div class="launch-overlay__status launch-overlay__status--error">
                {{ 'splash.failed' | transloco }}
              </div>
              <button
                type="button"
                class="launch-overlay__retry"
                (click)="retry.emit()"
              >
                {{ 'splash.retry' | transloco }}
              </button>
            } @else if (retryIn() !== null) {
              <div class="launch-overlay__status" aria-live="off">
                {{
                  'connection.restoringIn' | transloco: { s: retrySeconds() }
                }}
              </div>
              <button
                type="button"
                class="launch-overlay__retry"
                (click)="retrySession.emit()"
              >
                {{ 'connection.retry' | transloco }}
              </button>
            } @else {
              <div class="launch-overlay__status-row">
                <span class="launch-overlay__status">
                  {{ statusKey() | transloco }}
                </span>
                @if (showCancelConfig()) {
                  <button
                    type="button"
                    class="launch-overlay__cancel"
                    (click)="cancelConfig.emit()"
                  >
                    {{ 'common.cancel' | transloco }}
                  </button>
                }
              </div>
            }
          </div>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: contents;
    }

    .launch-overlay {
      position: fixed;
      inset: 0;
      z-index: var(--app-layer-launch);
      background: var(--app-bg);
      color: var(--app-text);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      /* Isolate overlay layout, style, and paint from concurrent route/DOM mounting underneath. */
      contain: strict;
      isolation: isolate;
      will-change: opacity;
      opacity: 1;
      transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .launch-overlay--dismissing {
      opacity: 0;
      pointer-events: none;
    }

    .launch-overlay--dismissing .launch-brand-stage {
      transform: translate3d(0, -6px, 0) scale(0.975);
    }

    .launch-overlay--dismissing .launch-overlay__footer {
      opacity: 0;
      transform: translate3d(0, 4px, 0);
    }

    .launch-recovery {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      box-sizing: border-box;
      /* Equal outer tracks with zero vertical container padding preserve exact
         viewport-center (50%) alignment with native and HTML splash surfaces. */
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr) 96px minmax(min-content, 1fr);
      justify-items: center;
      align-items: start;
      padding: 0 20px;
      text-align: center;
      overflow-wrap: anywhere;
    }

    .launch-recovery::before {
      content: '';
      grid-row: 1;
      min-height: calc(20px + var(--soms-safe-top, 0px));
    }

    .launch-recovery .launch-brand-stage__logo {
      grid-row: 2;
    }

    .launch-recovery__content {
      grid-row: 3;
      width: min(100%, 400px);
      padding: 20px 0 calc(24px + var(--soms-safe-bottom, 0px));
      display: grid;
      gap: 10px;
    }

    .launch-recovery h2 {
      margin: 0;
      font-size: 19px;
      line-height: 26px;
    }

    .launch-recovery p {
      margin: 0;
      font-size: 14px;
      line-height: 22px;
    }

    .launch-recovery__actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 12px;
      margin-top: 10px;
    }

    .launch-recovery__actions .launch-recovery__confirm {
      color: var(--app-danger);
      border-color: currentColor;
    }

    .launch-brand-stage {
      position: relative;
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      contain: layout style paint;
      will-change: transform;
      transform: translate3d(0, 0, 0) scale(1);
      transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    /* Pre-promoted compositor wrapper so the lift transition never triggers SVG re-rasterization
       or competes with the inner breathing animation on the same element. */
    .launch-brand-stage__logo-motion {
      display: block;
      width: 96px;
      height: 96px;
      flex-shrink: 0;
      contain: layout size style;
      will-change: transform;
      backface-visibility: hidden;
      transform: translate3d(0, 0, 0);
      transition: transform 300ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .launch-brand-stage__logo-motion--lifted {
      transform: translate3d(0, -36px, 0);
    }

    .launch-brand-stage__logo {
      display: block;
      width: 96px;
      height: 96px;
      flex-shrink: 0;
      will-change: opacity;
    }

    .launch-brand-stage__node {
      transform-box: fill-box;
      transform-origin: center;
    }

    .launch-brand-stage__logo--breathing {
      animation: launch-mark-breathe 2.4s ease-in-out 560ms infinite;
    }

    .launch-brand-stage__logo--breathing .launch-brand-stage__node {
      animation: launch-node-breathe 2.4s ease-in-out 560ms infinite;
    }

    .launch-brand-stage__text {
      position: absolute;
      top: calc(50% + 26px);
      left: 24px;
      right: 24px;
      text-align: center;
      contain: layout style paint;
      will-change: transform, opacity;
      backface-visibility: hidden;
      opacity: 0;
      transform: translate3d(0, 8px, 0);
      transition:
        opacity 240ms cubic-bezier(0.22, 1, 0.36, 1) 60ms,
        transform 280ms cubic-bezier(0.22, 1, 0.36, 1) 60ms;
    }

    .launch-brand-stage__text--visible {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }

    .launch-brand-stage__title {
      display: inline-flex;
      align-items: baseline;
      justify-content: center;
      font-size: 27px;
      line-height: 32px;
      font-weight: 700;
      letter-spacing: 1.4px;
    }

    .launch-brand-stage__im {
      color: var(--app-action-primary);
      font-size: 20px;
      line-height: 24px;
      font-weight: 600;
      letter-spacing: 0;
      margin-left: 1px;
      opacity: 0.92;
    }

    .launch-brand-stage__tagline {
      margin-top: 8px;
      font-size: 13px;
      line-height: 20px;
      color: var(--app-text-muted);
    }

    .launch-overlay__footer {
      position: absolute;
      left: 24px;
      right: 24px;
      bottom: calc(32px + var(--soms-safe-bottom, 0px));
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 12px;
      z-index: 1;
      contain: layout style;
      will-change: transform, opacity;
      backface-visibility: hidden;
      opacity: 0;
      transform: translate3d(0, 6px, 0);
      transition:
        opacity 220ms cubic-bezier(0.22, 1, 0.36, 1) 60ms,
        transform 260ms cubic-bezier(0.22, 1, 0.36, 1) 60ms;
    }

    .launch-overlay__footer--visible {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }

    .launch-overlay__status-row {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 20px;
    }

    .launch-overlay__status {
      font-size: 13px;
      line-height: 20px;
      letter-spacing: 0.02em;
      color: var(--app-text-muted);
      max-width: 360px;
    }

    .launch-overlay__cancel {
      position: absolute;
      left: calc(100% + 8px);
      top: 0;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 20px;
      padding: 0 6px;
      margin: 0;
      border: none;
      border-radius: var(--app-radius-xs, 4px);
      background: transparent;
      color: var(--app-action-primary);
      font-family: inherit;
      font-size: 13px;
      font-weight: 500;
      line-height: 20px;
      white-space: nowrap;
      cursor: pointer;
      animation: launch-cancel-fade 160ms cubic-bezier(0.2, 0, 0, 1);
      transition:
        color 140ms ease,
        background-color 140ms ease;
    }

    .launch-overlay__cancel::before {
      content: '';
      position: absolute;
      inset: -12px -8px;
    }

    .launch-overlay__cancel:hover {
      color: var(--app-action-primary-hover);
      background: color-mix(
        in srgb,
        var(--app-action-primary) 10%,
        transparent
      );
    }

    .launch-overlay__status--error {
      color: var(--app-text);
    }

    .launch-overlay__retry {
      box-sizing: border-box;
      min-height: 40px;
      line-height: 20px;
      padding: 9px 20px;
      border: 1px solid var(--app-border);
      border-radius: 20px;
      background: var(--app-surface);
      color: var(--app-text);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition:
        background-color 140ms ease,
        border-color 140ms ease;
    }

    .launch-overlay__retry:hover {
      background: var(--app-hover);
      border-color: var(--app-border-strong);
    }

    @media (prefers-reduced-motion: reduce) {
      .launch-overlay,
      .launch-brand-stage,
      .launch-brand-stage__logo-motion,
      .launch-brand-stage__text,
      .launch-overlay__footer {
        transition: none;
      }

      .launch-brand-stage__logo--breathing,
      .launch-brand-stage__logo--breathing .launch-brand-stage__node,
      .launch-overlay__cancel {
        animation: none;
      }
    }

    @keyframes launch-cancel-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }

    @keyframes launch-mark-breathe {
      0%,
      100% {
        opacity: 1;
      }
      50% {
        opacity: 0.9;
      }
    }

    @keyframes launch-node-breathe {
      0%,
      100% {
        transform: scale(1);
        opacity: 1;
      }
      50% {
        transform: scale(1.16);
        opacity: 0.82;
      }
    }
  `,
})
export class AppLaunchOverlayComponent implements OnDestroy {
  protected readonly startup = inject(SessionStartupService);
  readonly mode = input.required<LaunchMode>();
  readonly stage = input.required<StartupStage>();
  readonly failed = input<boolean>(false);
  readonly retryIn = input<number | null>(null);
  readonly retry = output<void>();
  readonly retrySession = output<void>();
  readonly cancelConfig = output<void>();

  protected readonly dismissed = signal(false);
  protected readonly showCancelConfig = signal(false);
  private dismissTimer: ReturnType<typeof setTimeout> | null = null;
  private cancelConfigTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly retrySeconds = computed(() =>
    Math.max(1, Math.ceil((this.retryIn() ?? 0) / 1000)),
  );

  protected readonly statusKey = computed(() => {
    if (this.failed()) return 'splash.failed';
    switch (this.stage()) {
      case 'session':
        return 'splash.session';
      case 'config':
        return 'splash.config';
      case 'threads':
        return 'splash.threads';
      case 'interface':
        return 'splash.interface';
      case 'failed':
        return 'splash.failed';
      default:
        return 'splash.preparing';
    }
  });

  constructor() {
    effect(() => {
      const readyToDismiss =
        this.mode() === 'ready' &&
        !this.failed() &&
        !this.startup.databaseRecovery();
      this.clearDismissTimer();
      if (!readyToDismiss) {
        this.dismissed.set(false);
        return;
      }
      if (
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ) {
        this.dismissed.set(true);
        return;
      }
      this.dismissTimer = setTimeout(() => {
        this.dismissTimer = null;
        this.dismissed.set(true);
      }, LAUNCH_DISMISS_MS);
    });

    effect(() => {
      const connectingConfig =
        this.stage() === 'config' &&
        !this.failed() &&
        this.retryIn() === null &&
        !this.startup.databaseRecovery() &&
        this.mode() !== 'ready';
      this.clearCancelConfigTimer();
      if (!connectingConfig) {
        this.showCancelConfig.set(false);
        return;
      }
      this.showCancelConfig.set(false);
      this.cancelConfigTimer = setTimeout(() => {
        this.cancelConfigTimer = null;
        if (this.stage() === 'config' && this.mode() !== 'ready' && !this.failed()) {
          this.showCancelConfig.set(true);
        }
      }, LAUNCH_CONFIG_CANCEL_DELAY_MS);
    });
  }

  ngOnDestroy(): void {
    this.clearDismissTimer();
    this.clearCancelConfigTimer();
  }

  private clearDismissTimer(): void {
    if (this.dismissTimer !== null) {
      clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
  }

  private clearCancelConfigTimer(): void {
    if (this.cancelConfigTimer !== null) {
      clearTimeout(this.cancelConfigTimer);
      this.cancelConfigTimer = null;
    }
  }
}
