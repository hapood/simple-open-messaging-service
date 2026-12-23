import { ChangeDetectionStrategy, Component, inject, viewChild } from '@angular/core';
import { DialogRef,DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { ProfileEditorComponent } from '../profile-editor/profile-editor.component';

import { LogoutService } from '../../services/logout.service';

/**
 * EDIT_PROFILE wires the shared {@link ProfileEditorComponent} to the dialog lifecycle. The editor is
 * purely presentational for navigation; this host owns the side effects: back / navigate-away → the injected dialog ref,
 * save → `dialogRef.close(true)`, logout → close + the shared
 * {@link LogoutService} choreography. Used on every layout; compact renders it as a full-screen page.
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

  requestBack(): void { this.goBack(); }

  private readonly logoutService = inject(LogoutService);

  private readonly editor = viewChild(ProfileEditorComponent);

  goBack() {
    const editor = this.editor();
    if (editor?.avatarDraft()) return editor.cancelAvatarEdit();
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
