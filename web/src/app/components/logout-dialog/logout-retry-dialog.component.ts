import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogRef, type DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { AppIconType, IconComponent } from '../icon/icon.component';

@Component({
  selector: 'app-logout-retry-dialog',
  imports: [MatButtonModule, TranslocoPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../confirm-dialog/confirm-dialog.component.scss',
  template: `
    <div class="confirm danger">
      <div class="header">
        <span class="leading-icon" aria-hidden="true">
          <app-icon
            [type]="icon"
            [style]="{ width: '22px', height: '22px' }"
          />
        </span>
        <h2 class="title">{{ 'auth.logoutDecision.interrupted' | transloco }}</h2>
      </div>
      <p class="message">{{ 'auth.logoutDecision.incomplete' | transloco }}</p>
      <div class="actions">
        <button
          type="button"
          mat-flat-button
          color="primary"
          (click)="ref.close('retry')"
        >
          {{ 'common.retry' | transloco }}
        </button>
      </div>
    </div>
  `,
})
export class LogoutRetryDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
    backdropDismiss: false,
  };
  protected readonly ref = inject(DialogRef);
  protected readonly icon = AppIconType.ERROR_OUTLINE;
  requestBack(): void {
    /* The terminated business UI cannot be resumed. */
  }
}
