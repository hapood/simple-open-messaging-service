import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type {
  LaunchMode,
  StartupStage,
} from '../../services/session-startup.service';

@Component({
  selector: 'app-launch-overlay',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (mode() !== 'ready' || failed()) {
      <div
        class="launch-overlay"
        [class.launch-overlay--skeleton]="mode() === 'skeleton'"
        [class.launch-overlay--intro]="mode() === 'brand-intro'"
        role="status"
        aria-live="polite"
      >
        @if (mode() === 'skeleton') {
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
            <img
              class="launch-brand-stage__logo"
              [class.launch-brand-stage__logo--lifted]="
                mode() === 'brand-intro'
              "
              src="logo.svg"
              alt=""
            />
            <div
              class="launch-brand-stage__text"
              [class.launch-brand-stage__text--visible]="
                mode() === 'brand-intro'
              "
            >
              <div class="launch-brand-stage__title">SOMS.im</div>
              <div class="launch-brand-stage__tagline">
                {{ 'splash.tagline' | transloco }}
              </div>
            </div>
          </div>
        }

        <div class="launch-overlay__footer">
          <div class="launch-overlay__status">
            {{ statusKey() | transloco }}
          </div>
          @if (failed()) {
            <button
              type="button"
              class="launch-overlay__retry"
              (click)="retry.emit()"
            >
              {{ 'splash.retry' | transloco }}
            </button>
          } @else if (retryIn() !== null) {
            <div class="launch-overlay__status" aria-live="off">
              {{ 'connection.restoringIn' | transloco: { s: retrySeconds() } }}
            </div>
            <button
              type="button"
              class="launch-overlay__retry"
              (click)="retrySession.emit()"
            >
              {{ 'connection.retry' | transloco }}
            </button>
          }
        </div>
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
      /* Opaque startup presentation stays below the shared recovery-dialog tier. */
      z-index: var(--app-layer-launch);
      background: var(--app-bg);
      color: var(--app-text);
      display: flex;
      flex-direction: column;
      overflow: hidden;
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
      width: 96px;
      height: 96px;
      flex-shrink: 0;
      object-fit: contain;
      transform: translateY(0);
      transition: transform 320ms cubic-bezier(0, 0, 0.2, 1);
    }

    .launch-brand-stage__logo--lifted {
      transform: translateY(-24px);
    }

    .launch-brand-stage__text {
      position: absolute;
      top: calc(50% + 48px);
      left: 24px;
      right: 24px;
      text-align: center;
      opacity: 0;
      transition: opacity 220ms ease 100ms;
    }

    .launch-brand-stage__text--visible {
      opacity: 1;
    }

    .launch-brand-stage__title {
      font-size: 28px;
      line-height: 36px;
      font-weight: 700;
      letter-spacing: 0.06em;
    }

    .launch-brand-stage__tagline {
      margin-top: 10px;
      font-size: 12px;
      line-height: 18px;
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
      bottom: calc(28px + var(--soms-safe-bottom, 0px));
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 12px;
      z-index: 1;
    }

    .launch-overlay__status {
      font-size: 12px;
      line-height: 18px;
      letter-spacing: 0.04em;
      color: var(--app-text-muted);
    }

    .launch-overlay__retry {
      box-sizing: border-box;
      height: 36px;
      line-height: 20px;
      padding: 0 16px;
      border: 1px solid var(--app-border);
      border-radius: 8px;
      background: var(--app-surface);
      color: var(--app-text);
      font-size: 13px;
      cursor: pointer;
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

    @keyframes launch-pulse {
      0%,
      100% {
        opacity: 0.45;
      }
      50% {
        opacity: 0.85;
      }
    }
  `,
})
export class AppLaunchOverlayComponent {
  readonly mode = input.required<LaunchMode>();
  readonly stage = input.required<StartupStage>();
  readonly failed = input<boolean>(false);
  readonly retryIn = input<number | null>(null);
  readonly retry = output<void>();
  readonly retrySession = output<void>();
  protected readonly retrySeconds = computed(() =>
    Math.max(1, Math.ceil((this.retryIn() ?? 0) / 1000)),
  );

  protected readonly skeletonRows = [0, 1, 2, 3, 4, 5, 6];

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
}
