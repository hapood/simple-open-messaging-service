import { ChangeDetectionStrategy,Component,inject,input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogRef,DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';

import { AppIconType,IconComponent } from '../icon/icon.component';

/**
 * Once-per-launch, non-blocking notice reserved for future client API incompatibility checks.
 * The native compatibility predicate currently accepts all valid client bootstrap responses;
 * when enabled, an incompatible installation requires a new app package.
 * Opened via {@link PopupType.CLIENT_INCOMPATIBLE} on the shared root popup layer, so it inherits the
 * backdrop, the centered responsive modal card, the enter/leave motion, the
 * system-back-to-dismiss contract, and the z-1000 modal tier — all without per-call wiring.
 *
 * Heights follow the project integer-pixel rule (integer line-heights + paddings) so the dialog card's
 * offsetHeight is whole-pixel at any line wrap count.
 */
@Component({
  selector: 'app-client-incompatible-dialog',
  imports: [MatButtonModule, TranslocoPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="dialog">
      <div class="header">
        <span class="leading-icon" aria-hidden="true">
          <app-icon [type]="AppIconType.REPORT" [style]="{ width: '22px', height: '22px' }"></app-icon>
        </span>
        <h2 class="title">{{ 'clientCompat.incompatibleTitle' | transloco }}</h2>
      </div>
      <p class="message">{{ 'clientCompat.incompatibleMessage' | transloco: { version: serverVersion() } }}</p>
      <div class="actions">
        <button type="button" mat-flat-button color="primary" (click)="acknowledge()">
          {{ 'clientCompat.incompatibleDismiss' | transloco }}
        </button>
      </div>
    </div>
  `,
  styles: [`
    .dialog {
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

    .leading-icon {
      flex: 0 0 22px;
      width: 22px;
      height: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--app-warning);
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

    .actions {
      display: flex;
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
  `],
})
export class ClientIncompatibleDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
    backdropDismiss: false,
  };

  private readonly dialogRef = inject(DialogRef);

  requestBack(): void { /* This notice requires explicit acknowledgement. */ }


  /** Exposed so the template can reference the fixed warning glyph (`AppIconType.REPORT`). */
  protected readonly AppIconType = AppIconType;
  /** The backend version the shell is incompatible with — interpolated into the message copy. */
  readonly serverVersion = input.required<string>();

  acknowledge(): void {
    this.dialogRef.close(undefined);
  }
}
