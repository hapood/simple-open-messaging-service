import { ChangeDetectionStrategy, Component, inject, viewChild } from '@angular/core';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { LogoutService } from '../../services/logout.service';
import { ProfileEditorComponent } from '../profile-editor/profile-editor.component';

/**
 * EDIT_PROFILE wires the shared {@link ProfileEditorComponent} to the dialog lifecycle. The editor is
 * purely presentational for navigation; this host owns the side effects: back / navigate-away → the injected dialog ref,
 * save → `dialogRef.close(true)`, logout → open the unified {@link LogoutService} modal and close this
 * pane once the user confirms sign-out so it doesn't leak past re-login.
 */
@Component({
  selector: 'app-edit-profile',
  imports: [ProfileEditorComponent],
  templateUrl: './edit-profile.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './edit-profile.component.scss',
})
export class EditProfileComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'adaptive',
    width: 480,
    height: 620,
    singleton: true,
  };

  private readonly dialogRef = inject(DialogRef);
  private readonly logoutService = inject(LogoutService);
  private readonly editor = viewChild(ProfileEditorComponent);

  requestBack(): void {
    this.goBack();
  }

  goBack() {
    const editor = this.editor();
    if (editor?.avatarDraft()) return editor.cancelAvatarEdit();
    this.dialogRef.close();
  }

  /** Save succeeded → close with `true` (PopupResult[EDIT_PROFILE]). */
  onSaved() {
    this.dialogRef.close(true);
  }

  /** Open the unified logout modal; close this pane once confirmed so the logout modal continues seamlessly. */
  onLogout() {
    this.logoutService.promptLogout(() => {
      if (!this.dialogRef.signal.aborted) {
        this.dialogRef.close();
      }
    });
  }
}
