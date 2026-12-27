import { ChangeDetectionStrategy, Component, inject, viewChild } from '@angular/core';
import { PopupType } from '../../services/dialog-contracts';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { DialogService } from '../../services/dialog.service';
import { LogoutService } from '../../services/logout.service';
import { AppIconType } from '../icon/model';
import { ProfileEditorComponent } from '../profile-editor/profile-editor.component';

/**
 * EDIT_PROFILE wires the shared {@link ProfileEditorComponent} to the dialog lifecycle. The editor is
 * purely presentational for navigation; this host owns the side effects: back / navigate-away → the injected dialog ref,
 * save → `dialogRef.close(true)`, logout → confirm + close + the shared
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
  private readonly dialogs = inject(DialogService);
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

  /** Confirm sign-out first; once confirmed, close this pane so it doesn't leak past re-login and run logout. */
  onLogout() {
    this.dialogs.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.LOG_OUT,
        titleKey: 'auth.logoutConfirm.title',
        messageKey: 'auth.logoutConfirm.message',
        messageParams: {},
        confirmKey: 'nav.logout',
        secondaryKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action !== 'confirm' || this.dialogRef.signal.aborted) return;
        this.dialogRef.close();
        this.logoutService.logout();
      },
    );
  }
}
