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

@Component({
  selector: 'app-launch-overlay',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let recovery = startup.databaseRecovery();
    @let dismissing = mode() === 'ready' && !failed() && !recovery;
    @if (!dismissed() || !dismissing) {
      <div
        class="launch-overlay"
        [class.launch-overlay--skeleton]="mode() === 'skeleton'"
        [class.launch-overlay--intro]="mode() === 'brand-intro'"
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
        } @else if (mode() === 'skeleton') {
          <div class="launch-skeleton" aria-hidden="true">
            <aside class="launch-skeleton__rail">
              <div class="sk-circle sk-circle--lg"></div>
              <div class="sk-circle"></div>
              <div class="sk-circle"></div>
              <div class="sk-circle"></div>
            </aside>
            <section class="launch-skeleton__list">
              <div class="launch-skeleton__header">
                <div class="sk-bar sk-bar--title"></div>
                <div class="sk-circle sk-circle--sm"></div>
              </div>
              <div class="launch-skeleton__search">
                <div class="sk-bar sk-bar--search"></div>
              </div>
              @for (item of skeletonRows; track item) {
                <div class="launch-skeleton__row">
                  <div class="sk-circle sk-circle--avatar"></div>
                  <div class="launch-skeleton__row-body">
                    <div class="sk-bar sk-bar--name"></div>
                    <div class="sk-bar sk-bar--preview"></div>
                  </div>
                </div>
              }
            </section>
            <main class="launch-skeleton__chat">
              <div class="launch-skeleton__chat-header">
                <div class="sk-circle sk-circle--avatar"></div>
                <div class="sk-bar sk-bar--chat-title"></div>
              </div>
              <div class="launch-skeleton__messages">
                <div class="sk-bubble sk-bubble--in"></div>
                <div class="sk-bubble sk-bubble--out"></div>
                <div class="sk-bubble sk-bubble--in sk-bubble--wide"></div>
                <div class="sk-bubble sk-bubble--out sk-bubble--short"></div>
              </div>
              <div class="launch-skeleton__composer">
                <div class="sk-bar sk-bar--composer"></div>
              </div>
            </main>
          </div>
        } @else {
          <div class="launch-brand-stage">
            <svg
              class="launch-brand-stage__logo"
              [class.launch-brand-stage__logo--lifted]="
                mode() === 'brand-intro'
              "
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
            <div
              class="launch-brand-stage__text"
              [class.launch-brand-stage__text--visible]="
                mode() === 'brand-intro'
              "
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

        @if (!recovery && showFooter()) {
          <div
            class="launch-overlay__footer"
            [class.launch-overlay__footer--card]="
              mode() === 'skeleton' && (failed() || retryIn() !== null)
            "
            [class.launch-overlay__footer--quiet]="
              !failed() && retryIn() === null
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
              <div class="launch-overlay__status">
                {{ statusKey() | transloco }}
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
      opacity: 1;
      transition: opacity 180ms cubic-bezier(0.2, 0, 0, 1);
    }

    .launch-overlay--dismissing {
      opacity: 0;
      pointer-events: none;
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
    }

    .launch-brand-stage__logo {
      display: block;
      width: 96px;
      height: 96px;
      flex-shrink: 0;
      transform: translateY(0);
      transition: transform 320ms cubic-bezier(0.2, 0, 0, 1);
    }

    .launch-brand-stage__logo--lifted {
      transform: translateY(-36px);
    }

    .launch-brand-stage__node {
      transform-box: fill-box;
      transform-origin: center;
    }

    .launch-brand-stage__logo--breathing {
      animation: launch-mark-breathe 2.4s ease-in-out 400ms infinite;
    }

    .launch-brand-stage__logo--breathing .launch-brand-stage__node {
      animation: launch-node-breathe 2.4s ease-in-out 400ms infinite;
    }

    .launch-brand-stage__text {
      position: absolute;
      top: calc(50% + 26px);
      left: 24px;
      right: 24px;
      text-align: center;
      opacity: 0;
      transform: translateY(6px);
      transition:
        opacity 220ms ease 80ms,
        transform 260ms cubic-bezier(0.2, 0, 0, 1) 80ms;
    }

    .launch-brand-stage__text--visible {
      opacity: 1;
      transform: translateY(0);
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

    .launch-skeleton {
      flex: 1;
      display: flex;
      min-height: 0;
      padding-top: var(--soms-safe-top, 0px);
    }

    .launch-skeleton__rail {
      display: none;
      width: 68px;
      padding: 16px 0;
      border-right: 1px solid var(--app-border);
      flex-direction: column;
      align-items: center;
      gap: 20px;
      flex-shrink: 0;
    }

    .launch-skeleton__list {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      padding: 12px 16px;
      gap: 12px;
      border-right: 1px solid var(--app-border);
    }

    .launch-skeleton__header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 40px;
    }

    .launch-skeleton__search {
      height: 36px;
    }

    .launch-skeleton__row {
      display: flex;
      align-items: center;
      gap: 12px;
      height: 56px;
    }

    .launch-skeleton__row-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .launch-skeleton__chat {
      display: none;
      flex: 1;
      min-width: 0;
      flex-direction: column;
    }

    .launch-skeleton__chat-header {
      display: flex;
      align-items: center;
      gap: 12px;
      height: 64px;
      padding: 0 20px;
      border-bottom: 1px solid var(--app-border);
    }

    .launch-skeleton__messages {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 20px;
    }

    .launch-skeleton__composer {
      height: 64px;
      padding: 12px 20px;
      border-top: 1px solid var(--app-border);
    }

    .sk-circle,
    .sk-bar,
    .sk-bubble {
      background: var(--app-border);
      animation: launch-pulse 1.4s ease-in-out infinite;
    }

    .sk-circle {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    .sk-circle--sm {
      width: 28px;
      height: 28px;
    }

    .sk-circle--lg {
      width: 40px;
      height: 40px;
    }

    .sk-circle--avatar {
      width: 44px;
      height: 44px;
    }

    .sk-bar {
      border-radius: 6px;
    }

    .sk-bar--title {
      width: 120px;
      height: 20px;
    }

    .sk-bar--search {
      width: 100%;
      height: 36px;
      border-radius: 18px;
    }

    .sk-bar--name {
      width: 42%;
      height: 14px;
    }

    .sk-bar--preview {
      width: 72%;
      height: 12px;
    }

    .sk-bar--chat-title {
      width: 160px;
      height: 16px;
    }

    .sk-bar--composer {
      width: 100%;
      height: 40px;
      border-radius: 20px;
    }

    .sk-bubble {
      height: 44px;
      width: 48%;
      border-radius: 14px;
    }

    .sk-bubble--in {
      align-self: flex-start;
    }

    .sk-bubble--out {
      align-self: flex-end;
    }

    .sk-bubble--wide {
      width: 62%;
      height: 56px;
    }

    .sk-bubble--short {
      width: 34%;
      height: 40px;
    }

    .launch-overlay__footer {
      position: fixed;
      left: 24px;
      right: 24px;
      bottom: calc(32px + var(--soms-safe-bottom, 0px));
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 12px;
      z-index: 1;
    }

    .launch-overlay__footer--quiet {
      opacity: 0;
      animation: launch-status-reveal 240ms ease 600ms forwards;
    }

    .launch-overlay__footer--card {
      left: 50%;
      right: auto;
      transform: translateX(-50%);
      width: max-content;
      max-width: calc(100% - 48px);
      padding: 14px 20px;
      border: 1px solid var(--app-border);
      border-radius: 16px;
      background: var(--app-surface);
      box-shadow: var(--app-shadow-2);
    }

    .launch-overlay__status {
      font-size: 13px;
      line-height: 20px;
      letter-spacing: 0.02em;
      color: var(--app-text-muted);
      max-width: 360px;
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

    /* Tablet: 2-column (conversation list + chat pane) */
    @media (min-width: 768px) {
      .launch-skeleton__list {
        flex: 0 0 320px;
      }

      .launch-skeleton__chat {
        display: flex;
      }
    }

    /* Desktop: 3-column (navigation rail + conversation list + chat pane) */
    @media (min-width: 1200px) {
      .launch-skeleton__rail {
        display: flex;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .launch-overlay,
      .launch-brand-stage__logo,
      .launch-brand-stage__text {
        transition: none;
      }

      .launch-brand-stage__logo--breathing,
      .launch-brand-stage__logo--breathing .launch-brand-stage__node {
        animation: none;
      }
    }

    @keyframes launch-pulse {
      0%,
      100% {
        opacity: 0.45;
      }
      50% {
        opacity: 0.85;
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

    @keyframes launch-status-reveal {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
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

  protected readonly dismissed = signal(false);
  private dismissTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly retrySeconds = computed(() =>
    Math.max(1, Math.ceil((this.retryIn() ?? 0) / 1000)),
  );

  protected readonly skeletonRows = [0, 1, 2, 3, 4, 5, 6];

  protected readonly showFooter = computed(() => {
    if (this.failed() || this.retryIn() !== null) return true;
    // In skeleton mode, the pulsing skeleton itself communicates interface preparation.
    return this.mode() !== 'skeleton';
  });

  protected readonly statusKey = computed(() => {
    if (this.failed()) return 'splash.failed';
    switch (this.stage()) {
      case 'session':
        return 'splash.session';
      case 'config':
        return 'splash.config';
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
      }, 180);
    });
  }

  ngOnDestroy(): void {
    this.clearDismissTimer();
  }

  private clearDismissTimer(): void {
    if (this.dismissTimer !== null) {
      clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
  }
}
