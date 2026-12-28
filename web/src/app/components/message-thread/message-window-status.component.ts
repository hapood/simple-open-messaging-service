import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';
import { EmptyStateComponent } from '../empty-state/empty-state.component';
import { MessageWindowSkeletonComponent } from './message-window-skeleton.component';

export type MessageWindowStatus =
  | 'skeleton'
  | 'jump-failed'
  | 'jump-missing'
  | 'load-failed'
  | 'empty';

/** Window-level status overlays shared by the message thread and presentation previews. */
@Component({
  selector: 'app-message-window-status',
  imports: [
    MatButtonModule,
    TranslocoPipe,
    EmptyStateComponent,
    MessageWindowSkeletonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (status()) {
      @case ('skeleton') {
        <app-message-window-skeleton />
      }
      @case ('jump-failed') {
        <div class="msg-window-result" role="status">
          <svg
            class="msg-window-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5M12 8h.01" />
          </svg>
          <p>{{ 'chat.messageJumpFailed' | transloco }}</p>
          <div class="msg-window-actions">
            <button mat-flat-button type="button" (click)="retry.emit()">
              {{ 'common.retry' | transloco }}
            </button>
            <button
              mat-stroked-button
              type="button"
              (click)="returnToLatest.emit()"
            >
              {{ 'chat.scrollToLatestAria' | transloco }}
            </button>
          </div>
        </div>
      }
      @case ('jump-missing') {
        <div class="msg-window-result" role="status">
          <svg
            class="msg-window-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5M12 8h.01" />
          </svg>
          <p>{{ 'chat.messageNotFound' | transloco }}</p>
          <div class="msg-window-actions">
            <button
              mat-stroked-button
              type="button"
              (click)="returnToLatest.emit()"
            >
              {{ 'chat.scrollToLatestAria' | transloco }}
            </button>
          </div>
        </div>
      }
      @case ('load-failed') {
        <div class="msg-load-failed-overlay" role="status">
          <svg
            class="msg-load-failed-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v4.5" />
            <circle cx="12" cy="15.8" r="0.6" fill="currentColor" />
          </svg>
          <p class="msg-load-failed-title">
            {{ 'common.historyLoadFailed' | transloco }}
          </p>
          <button type="button" class="msg-load-retry" (click)="retry.emit()">
            <svg
              class="msg-load-retry-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path
                d="M21 12a9 9 0 1 1-2.64-6.36L21 8.28M21 3.5v4.78h-4.78"
              />
            </svg>
            <span>{{ 'common.retry' | transloco }}</span>
          </button>
        </div>
      }
      @case ('empty') {
        <div class="msg-empty-overlay">
          <app-empty-state [title]="emptyTitle()" [subtitle]="emptySubtitle()">
            <ng-content />
          </app-empty-state>
        </div>
      }
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .msg-empty-overlay {
      position: absolute;
      inset: 0 0 var(--soms-content-bottom-reserve, 0px);
      z-index: 1;
      pointer-events: none;
      transform: translateY(var(--kbd-lift-effective, 0px));
      transition: transform var(--kbd-duration, 60ms) ease-out;
      animation: msg-empty-fade 180ms ease-out;
    }
    .msg-window-result {
      position: absolute;
      inset: 0 0 var(--soms-content-bottom-reserve, 0px);
      z-index: 2;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 16px;
      padding: 24px;
      box-sizing: border-box;
      background: transparent;
      color: var(--app-text);
      line-height: 24px;
      text-align: center;
    }
    .msg-window-result p {
      margin: 0;
    }
    .msg-window-icon {
      display: block;
      width: 24px;
      height: 24px;
      color: var(--app-text-muted);
    }
    .msg-window-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 8px;
    }
    .msg-load-failed-overlay {
      position: absolute;
      inset: 0 0 var(--soms-content-bottom-reserve, 0px);
      z-index: 2;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 24px;
      box-sizing: border-box;
      text-align: center;
    }
    .msg-load-failed-icon {
      display: block;
      flex: 0 0 32px;
      width: 32px;
      height: 32px;
      color: var(--app-text-faint);
    }
    .msg-load-failed-title {
      margin: 0;
      color: var(--app-text);
      font-size: 15px;
      font-weight: 600;
      line-height: 22px;
    }
    .msg-load-retry {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 36px;
      margin-top: 4px;
      padding: 0 16px;
      border: 1px solid var(--app-border-strong);
      border-radius: 8px;
      background: var(--app-surface-elevated);
      box-shadow: var(--app-shadow-1);
      color: var(--app-text);
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      line-height: 20px;
      cursor: pointer;
      transition:
        background var(--app-motion-instant) var(--app-ease-standard),
        border-color var(--app-motion-instant) var(--app-ease-standard);
    }
    .msg-load-retry:active {
      background: var(--app-pressed);
    }
    .msg-load-retry:focus-visible {
      outline: 2px solid var(--app-focus-ring);
      outline-offset: 2px;
    }
    @media (hover: hover) and (pointer: fine) {
      .msg-load-retry:hover {
        background: var(--app-hover);
      }
    }
    .msg-load-retry-icon {
      display: block;
      flex: 0 0 14px;
      width: 14px;
      height: 14px;
    }
    @keyframes msg-empty-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .msg-empty-overlay {
        animation: none;
      }
      .msg-load-retry {
        transition: none;
      }
    }
  `,
})
export class MessageWindowStatusComponent {
  readonly status = input.required<MessageWindowStatus>();
  readonly emptyTitle = input('');
  readonly emptySubtitle = input('');
  readonly retry = output<void>();
  readonly returnToLatest = output<void>();
}
