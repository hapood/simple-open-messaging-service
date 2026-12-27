import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogLifecycle, DialogRef } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { AppIconType, IconComponent } from '../icon/icon.component';

@Component({
  selector: 'app-download-delete-dialog',
  standalone: true,
  imports: [MatButtonModule, MatCheckboxModule, TranslocoPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="confirm" [class.danger]="checked()">
      <div class="header">
        <span class="leading-icon" aria-hidden="true">
          <app-icon
            [type]="trashIcon"
            [style]="{ width: '22px', height: '22px' }"
          ></app-icon>
        </span>
        <h2 class="title">{{ titleKey() | transloco }}</h2>
      </div>
      <p class="message">{{ messageKey() | transloco: messageParams() }}</p>
      <div class="checkbox-row">
        <mat-checkbox
          [checked]="checked()"
          (change)="checked.set($event.checked)"
        >{{ checkboxKey() | transloco: messageParams() }}</mat-checkbox>
      </div>
      <div class="actions">
        <button
          type="button"
          mat-stroked-button
          class="app-secondary-action"
          (click)="requestBack()"
        >
          {{ 'common.cancel' | transloco }}
        </button>
        <button
          type="button"
          mat-flat-button
          [color]="checked() ? 'warn' : 'primary'"
          (click)="confirm()"
        >
          {{ (checked() ? checkedConfirmKey() : confirmKey()) | transloco }}
        </button>
      </div>
    </div>
  `,
  styleUrl: '../confirm-dialog/confirm-dialog.component.scss',
})
export class DownloadDeleteDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
  };

  private readonly dialogRef = inject(DialogRef);
  readonly titleKey = input.required<string>();
  readonly messageKey = input.required<string>();
  readonly messageParams = input.required<Record<string, unknown>>();
  readonly confirmKey = input.required<string>();
  readonly checkboxKey = input.required<string>();
  readonly checkedConfirmKey = input.required<string>();
  readonly trashIcon = AppIconType.TRASH;
  readonly checked = signal(false);

  confirm(): void {
    this.dialogRef.close({ deleteFiles: this.checked() });
  }

  requestBack(): void {
    this.dialogRef.close();
  }
}
