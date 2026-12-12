import { ChangeDetectionStrategy,Component,inject } from '@angular/core';
import { FitDialogDirective } from '../../directives/fit-dialog.directive';
import { DIALOG_REF,DialogLifecycle } from '../../services/dialog-lifecycle';
import { ProfileEditorComponent } from '../profile-editor/profile-editor.component';

import { LogoutService } from '../../services/logout.service';

/**
 * EDIT_PROFILE dialog host: a thin wrapper that pins the dialog height ([appFitDialog]) around the shared
 * {@link ProfileEditorComponent} body, wiring its outputs to the dialog + navigation lifecycle. The editor is
 * purely presentational for navigation; this host owns the side effects: back / navigate-away → the injected dialog ref,
 * save → `dialogRef.close(true)`, logout → close + the shared
 * {@link LogoutService} choreography. Used on every layout; compact renders it as a full-screen page.
 */
@Component({
  selector: 'app-edit-profile',
  imports: [FitDialogDirective, ProfileEditorComponent],
  templateUrl: './edit-profile.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './edit-profile.component.scss',
})
export class EditProfileComponent implements DialogLifecycle {
  private readonly dialogRef = inject(DIALOG_REF);

  requestBack(): void { this.dialogRef.close(); }

  private readonly logoutService = inject(LogoutService);

  /** Pins the dialog to its natural height (clamped to 80vh) on desktop so the body scrolls internally and
   *  the header stays fixed — matches the other popup dialogs. */
  readonly fitOpts = { minHeight: 380 } as const;

  goBack() {
    this.dialogRef.close();
  }
  /** Save succeeded → close with `true` (PopupResult[EDIT_PROFILE]). */
  onSaved() {
    this.dialogRef.close(true);
  }
  /** Close first so this pane doesn't leak past re-login, then run the shared logout choreography. */
  onLogout() {
    this.dialogRef.close();
    this.logoutService.logout();
  }
}
