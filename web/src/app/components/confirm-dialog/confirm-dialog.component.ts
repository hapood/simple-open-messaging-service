import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogLifecycle, DialogRef } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { AppIconType, IconComponent } from '../icon/icon.component';

@Component({
  selector: 'app-confirm-dialog',
  imports: [MatButtonModule, TranslocoPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="confirm" [class.danger]="danger()">
      <div class="header">
        <span class="leading-icon" aria-hidden="true">
          <app-icon
            [type]="icon()"
            [style]="{ width: '22px', height: '22px' }"
          ></app-icon>
        </span>
        <h2 class="title">{{ titleKey() | transloco }}</h2>
      </div>
      <p class="message">{{ messageKey() | transloco: messageParams() }}</p>
      <div class="actions">
        <button
          type="button"
          mat-stroked-button
          class="app-secondary-action"
          (click)="secondary()"
        >
          {{ secondaryKey() | transloco }}
        </button>
        <button
          type="button"
          mat-flat-button
          [color]="danger() ? 'warn' : 'primary'"
          (click)="confirm()"
        >
          {{ confirmKey() | transloco }}
        </button>
      </div>
    </div>
  `,
  styleUrl: './confirm-dialog.component.scss',
})
export class ConfirmDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
  };

  private readonly dialogRef = inject(DialogRef);

  readonly icon = input.required<AppIconType>();
  readonly titleKey = input.required<string>();
  readonly messageKey = input.required<string>();
  readonly messageParams = input.required<Record<string, unknown>>();
  readonly confirmKey = input.required<string>();
  readonly secondaryKey = input.required<string>();
  readonly danger = input.required<boolean>();

  confirm(): void {
    this.dialogRef.close({ action: 'confirm' });
  }

  secondary(): void {
    this.dialogRef.close({ action: 'secondary' });
  }

  requestBack(): void {
    this.dialogRef.close();
  }
}
