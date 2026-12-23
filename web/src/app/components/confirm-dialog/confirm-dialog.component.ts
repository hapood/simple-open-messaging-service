import {
ChangeDetectionStrategy,
Component,
computed,
inject,
input,
signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogRef,DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';

import { AppIconType,IconComponent } from '../icon/icon.component';

/**
 * Generic app-level "are you sure?" dialog — the unmissable confirm for destructive / consequential
 * actions. Opened via {@link PopupType.CONFIRM} on the shared root popup layer, so it inherits the
 * backdrop, the centered responsive modal card, the enter/leave motion, the
 * history-back-to-cancel contract, and the z-1000 modal tier (above every shell/pane layer, below only
 * the lightbox viewers) — all without per-call wiring.
 *
 * The dialog is fully parameterized by translation keys + a danger flag so any caller can reuse it:
 *   confirm(true)  → confirm button / Enter
 *   cancel()       → cancel button / system-back (delivers undefined, treated as "no")
 * Only a `true` result triggers the caller's action, so a back-button dismiss is indistinguishable from
 * the Cancel button — the action never fires on an accidental dismiss.
 *
 * Heights follow the project integer-pixel rule (integer line-heights + paddings) so the dialog card's
 * offsetHeight is whole-pixel at any line wrap count.
 */
@Component({
  selector: 'app-confirm-dialog',
  imports: [MatButtonModule, MatCheckboxModule, TranslocoPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="confirm" [class.danger]="effectiveDanger()">
      @if (titleKey(); as title) {
        <div class="header">
          <span class="leading-icon" aria-hidden="true">
            <app-icon
              [type]="icon()"
              [style]="{ width: '22px', height: '22px' }"
            ></app-icon>
          </span>
          <h2 class="title">{{ title | transloco }}</h2>
        </div>
        <p class="message">{{ messageKey() | transloco: messageParams() }}</p>
      } @else {
        <div class="header header--message-only">
          <span class="leading-icon" aria-hidden="true">
            <app-icon
              [type]="icon()"
              [style]="{ width: '22px', height: '22px' }"
            ></app-icon>
          </span>
          <p class="message message--inline">
            {{ messageKey() | transloco: messageParams() }}
          </p>
        </div>
      }
      @if (checkboxKey(); as checkbox) {
        <div class="checkbox-row">
          <mat-checkbox
            [checked]="checked()"
            (change)="checked.set($event.checked)"
            >{{ checkbox | transloco: messageParams() }}</mat-checkbox
          >
        </div>
      }
      <div class="actions">
        <button
          type="button"
          mat-stroked-button
          class="app-secondary-action"
          (click)="cancel()"
        >
          {{ cancelKey() | transloco }}
        </button>
        <button
          type="button"
          mat-flat-button
          [color]="effectiveDanger() ? 'warn' : 'primary'"
          (click)="confirm()"
        >
          {{ effectiveConfirmKey() | transloco }}
        </button>
      </div>
    </div>
  `,
  styles: [
    `
      .confirm {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        justify-content: center;
        min-height: 100%;
        box-sizing: border-box;
        padding: 20px 24px;
        text-align: left;
      }

      .header {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        margin: 0 0 8px;
      }
      .header--message-only {
        margin: 0 0 20px;
      }

      .leading-icon {
        flex: 0 0 22px;
        width: 22px;
        height: 24px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: var(--app-action-primary);
      }
      .header--message-only .leading-icon {
        height: 20px;
      }
      .confirm.danger .leading-icon {
        color: var(--app-danger);
      }

      .title {
        margin: 0;
        min-width: 0;
        font-size: 17px;
        font-weight: 600;
        line-height: 24px; /* integer line-height */
        color: var(--app-text);
      }

      .message {
        margin: 0 0 20px;
        font-size: 14px;
        line-height: 20px; /* integer line-height */
        color: var(--app-text-muted);
        white-space: normal;
        word-break: break-word;
      }
      .message--inline {
        margin: 0;
        min-width: 0;
      }

      .checkbox-row {
        margin: -8px 0 16px;
        line-height: 20px;
      }

      /* Right-aligned compact action buttons: real mat-stroked/mat-flat buttons preserve Material's
       state layer, ripple, and theming without stretching 50/50 across the card. */
      .actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 8px; /* integer gap */
        width: 100%;
      }
      .actions button {
        box-sizing: border-box;
        min-width: 72px;
        height: 36px;
        padding: 0 14px;
        line-height: 20px;
      }
    `,
  ],
})
export class ConfirmDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
  };

  private readonly dialogRef = inject(DialogRef);

  requestBack(): void { if (!this.requireChoice()) this.dialogRef.close(); }


  /** Glyph on the title row. Defaults to the warning triangle (REPORT icon). */
  readonly requireChoice = input(false);
  readonly icon = input(AppIconType.REPORT);
  /** Optional bold heading above the message. Omit for message-only confirms. */
  readonly titleKey = input<string>();
  /** Required body copy. May be parameterized via {@link messageParams}. */
  readonly messageKey = input.required<string>();
  readonly messageParams = input<Record<string, unknown>>({});
  readonly checkboxKey = input<string>();
  readonly checkedConfirmKey = input<string>();
  readonly checkedDanger = input<boolean>();
  readonly checked = signal(false);
  /** Confirm-button label key. Defaults to the generic "Confirm"; destructive callers pass the verb. */
  readonly confirmKey = input('common.confirm');
  /** Cancel-button label key. */
  readonly cancelKey = input('common.cancel');
  /** When true, the badge + confirm button flip to the danger (red) treatment. */
  readonly danger = input(false);
  readonly effectiveDanger = computed(() =>
    this.checked() && this.checkedDanger() !== undefined
      ? Boolean(this.checkedDanger())
      : this.danger(),
  );
  readonly effectiveConfirmKey = computed(() =>
    this.checked() && this.checkedConfirmKey()
      ? this.checkedConfirmKey()!
      : this.confirmKey(),
  );

  confirm(): void {
    this.dialogRef.close(
      { action: 'confirm', checked: Boolean(this.checkboxKey()) && this.checked() },
    );
  }

  cancel(): void {
    // Dismissal remains undefined so two-choice callers can distinguish it from the secondary action.
    this.dialogRef.close({ action: 'secondary' });
  }
}
