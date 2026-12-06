import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  AppIconType,
  IconComponent,
} from '../../components/icon/icon.component';

export type ErrorPageTone = 'neutral' | 'warning';

/**
 * Shared typographic layout for full-page HTTP error states (404, 403).
 * Adapts to both full-viewport routes and embedded preview containers.
 */
@Component({
  selector: 'app-error-page-shell',
  imports: [MatButtonModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './error-page-shell.component.scss',
  template: `
    <main class="error-page" [class.error-page--warning]="tone() === 'warning'">
      <section class="error-card" aria-labelledby="error-page-title">
        <div class="error-header">
          <span class="error-code" aria-hidden="true">{{ code() }}</span>
          <span class="error-header__sep" aria-hidden="true"></span>
          <h1 id="error-page-title" class="error-title">{{ title() }}</h1>
        </div>
        <p class="error-desc">{{ description() }}</p>

        @if (path() && path() !== '/' && path() !== '/**') {
          <div class="error-path" [title]="path()">
            <span class="error-path__label">{{ pathLabel() }}</span>
            <code class="error-path__value">{{ path() }}</code>
          </div>
        }

        <div class="error-actions">
          <button
            mat-flat-button
            color="primary"
            type="button"
            class="error-action-btn"
            (click)="primaryAction.emit()"
          >
            <app-icon
              matButtonIcon
              [type]="AppIcon.CHATS"
              [style]="{ width: '16px', height: '16px' }"
              aria-hidden="true"
            />
            <span>{{ primaryLabel() }}</span>
          </button>

          @if (showSecondary()) {
            <button
              mat-stroked-button
              type="button"
              class="error-action-btn app-secondary-action"
              (click)="secondaryAction.emit()"
            >
              <app-icon
                matButtonIcon
                [type]="AppIcon.BACK"
                [style]="{ width: '16px', height: '16px' }"
                aria-hidden="true"
              />
              <span>{{ secondaryLabel() }}</span>
            </button>
          }
        </div>
      </section>
    </main>
  `,
})
export class ErrorPageShellComponent {
  readonly code = input.required<string>();
  readonly title = input.required<string>();
  readonly description = input.required<string>();
  readonly path = input<string>('');
  readonly pathLabel = input<string>('');
  readonly primaryLabel = input.required<string>();
  readonly secondaryLabel = input<string>('');
  readonly showSecondary = input<boolean>(false);
  readonly tone = input<ErrorPageTone>('neutral');

  readonly primaryAction = output<void>();
  readonly secondaryAction = output<void>();

  readonly AppIcon = AppIconType;
}
