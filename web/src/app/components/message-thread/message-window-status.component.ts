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
        <div class="msg-load-failed-overlay">
          <button type="button" class="msg-load-retry" (click)="retry.emit()">
            <span class="msg-load-retry-ring" aria-hidden="true"></span>
            <span>{{ 'common.historyLoadFailed' | transloco }}</span>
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
      inset: 0;
      z-index: 1;
      pointer-events: none;
      transform: translateY(var(--kbd-lift-effective, 0px));
      transition: transform var(--kbd-duration, 60ms) ease-out;
      animation: msg-empty-fade 180ms ease-out;
    }
    .msg-window-result {
      position: absolute;
      inset: 0;
      z-index: 2;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 16px;
      padding: 24px;
      background: var(--app-surface);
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
      inset: 0;
      z-index: 2;
      display: grid;
      place-items: center;
    }
    .msg-load-retry {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 40px;
      padding: 0 14px;
      border: 0;
      border-radius: 20px;
      color: var(--app-warning);
      background: color-mix(
        in srgb,
        var(--app-warning) 16%,
        var(--app-surface)
      );
      cursor: pointer;
    }
    .msg-load-retry-ring {
      width: 20px;
      height: 20px;
      box-sizing: border-box;
      border: 2.5px solid
        color-mix(in srgb, var(--app-warning) 24%, transparent);
      border-top-color: var(--app-warning);
      border-radius: 50%;
      animation: msg-load-retry-spin 0.9s linear infinite;
    }
    @keyframes msg-load-retry-spin {
      to {
        transform: rotate(360deg);
      }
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
