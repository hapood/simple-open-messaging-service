import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogRef, type DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import type { UnconfirmedLogout } from '../../services/session/logout-operation';
import { AppIconType, IconComponent } from '../icon/icon.component';

@Component({
  selector: 'app-logout-decision-dialog',
  imports: [MatButtonModule, TranslocoPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../confirm-dialog/confirm-dialog.component.scss',
  template: `
    <div class="confirm warning">
      <div class="header">
        <span class="leading-icon" aria-hidden="true">
          <app-icon
            [type]="icon"
            [style]="{ width: '22px', height: '22px' }"
          />
        </span>
        <h2 class="title">{{ 'auth.logoutDecision.title' | transloco }}</h2>
      </div>
      <p class="message">
        {{
          (outcome().status === 'timedOut'
            ? 'auth.logoutDecision.timeout'
            : 'auth.logoutDecision.failed'
          ) | transloco
        }}
      </p>
      <div class="actions">
        <button
          type="button"
          mat-stroked-button
          class="app-secondary-action"
          (click)="ref.close('localOnly')"
        >
          {{ 'auth.logoutDecision.localOnly' | transloco }}
        </button>
        <button
          type="button"
          mat-flat-button
          color="primary"
          (click)="ref.close('retry')"
        >
          {{ 'auth.logoutDecision.retry' | transloco }}
        </button>
      </div>
    </div>
  `,
})
export class LogoutDecisionDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
    backdropDismiss: false,
  };
  readonly outcome = input.required<UnconfirmedLogout>();
  protected readonly ref = inject(DialogRef);
  protected readonly icon = AppIconType.ERROR_OUTLINE;
  requestBack(): void {
    /* Only an explicit user decision may advance logout. */
  }
}
