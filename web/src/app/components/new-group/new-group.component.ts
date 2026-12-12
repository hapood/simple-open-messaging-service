import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  OnDestroy,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { finalize, type Subscription } from 'rxjs';
import { FitDialogDirective } from '../../directives/fit-dialog.directive';
import {
  limitUnicodeCodePoints,
  unicodeCodePointLength,
} from '../../lib/unicode-text';
import { translateBizResult } from '../../services/biz-code';
import { apiPrefix } from '../../services/constants';
import { ConversationListService } from '../../services/conversation-list.service';
import { PopupType } from '../../services/dialog-contracts';
import { DIALOG_REF, DialogLifecycle } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import { GroupService } from '../../services/group.service';
import { ToastService } from '../../services/toast.service';
import { PageHeaderComponent } from '../page-header/page-header.component';
import { UserAvatarType } from '../user-avatar/model';
import { SnapshotAvatarComponent } from '../user-avatar/snapshot-avatar.component';

/**
 * New-group dialog for entering the group's name, avatar, and optional description.
 * Members can be invited after creation from the group-info panel.
 */
@Component({
  selector: 'app-new-group',
  imports: [
    PageHeaderComponent,
    SnapshotAvatarComponent,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    FormsModule,
    FitDialogDirective,
    TranslocoPipe,
  ],
  templateUrl: './new-group.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './new-group.component.scss',
})
export class NewGroupComponent implements OnDestroy, DialogLifecycle {
  private readonly dialogRef = inject(DIALOG_REF);

  requestBack(): void {
    this.dialogRef.close();
  }

  readonly fitOpts = { settleMs: 600, minHeight: 360 } as const;
  readonly UserAvatarType = UserAvatarType;
  readonly NAME_MAX = 31;
  /** Max length of the optional group description. */
  readonly DESC_MAX = 240;

  /** Staged avatar write value: the uploaded server-side storage coordinate submitted on create. */
  readonly pendingAvatar = signal<string | undefined>(undefined);
  /** Local cropped-file preview for the staged upload; display only, never persisted. */
  readonly avatarPreviewUrl = signal<string | undefined>(undefined);
  private avatarUpload?: Subscription;
  private destroyed = false;
  /** True while an avatar crop is uploading. */
  readonly avatarUploading = signal(false);
  /** True from the first create attempt until its response settles; guards clicks and Enter. */
  readonly submitting = signal(false);

  /** Group name — user-entered (never prefilled); required, must be non-empty. */
  readonly name = signal('');
  /** Optional group description. */
  readonly description = signal('');

  private readonly routeService = inject(DialogService);
  private readonly groupService = inject(GroupService);
  private readonly http = inject(HttpClient);
  private readonly transloco = inject(TranslocoService);
  private readonly convList = inject(ConversationListService);
  private readonly toast = inject(ToastService);

  /** User typed into the name field. */
  onNameInput(v: string) {
    this.name.set(limitUnicodeCodePoints(v, this.NAME_MAX));
  }

  /** User typed into the description field. */
  onDescInput(v: string) {
    this.description.set(limitUnicodeCodePoints(v, this.DESC_MAX));
  }

  nameLength(): number {
    return unicodeCodePointLength(this.name());
  }

  descriptionLength(): number {
    return unicodeCodePointLength(this.description());
  }

  /** Close the dialog unless a create request is in flight. */
  onBack() {
    if (this.submitting()) return;
    this.dialogRef.close();
  }

  /** Pick a group photo via the cropper, preview it locally, and stage the uploaded write value. */
  pickAvatar(fileInput: HTMLInputElement) {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    this.routeService.popupDlg(PopupType.AVATAR_EDITOR, { file }, (res) => {
      if (res?.file && !this.destroyed) this.uploadAvatar(res.file);
    });
  }

  private uploadAvatar(file: File) {
    // Local preview from the cropped file; the uploaded URL is only the write value for creation.
    this.setAvatarPreview(file);
    this.avatarUploading.set(true);
    // /upload/avatar runs the server-side sharp cover-crop, so it needs only the file (no w/h —
    // avatars are square). Returns { avatar } (a /uploads/avatars/ url) staged until group creation.
    const fd = new FormData();
    fd.append('file', file);
    this.avatarUpload = this.http
      .post<{
        code: number;
        data?: { avatar: string };
      }>(`${apiPrefix()}/upload/avatar`, fd)
      .subscribe({
        next: (res) => {
          if (res?.code === 0 && res.data?.avatar)
            this.pendingAvatar.set(res.data.avatar);
          else this.clearStagedAvatar();
        },
        error: () => {
          this.clearStagedAvatar();
          this.toast.warn(this.transloco.translate('errors.networkError'));
        },
      });
    this.avatarUpload.add(() => this.avatarUploading.set(false));
  }

  private setAvatarPreview(file: File): void {
    this.clearStagedAvatar();
    this.avatarPreviewUrl.set(URL.createObjectURL(file));
  }

  /** A staged write value is only valid together with its preview and a successful upload. */
  private clearStagedAvatar(): void {
    this.avatarUpload?.unsubscribe();
    this.avatarUpload = undefined;
    const url = this.avatarPreviewUrl();
    if (url) URL.revokeObjectURL(url);
    this.avatarPreviewUrl.set(undefined);
    this.pendingAvatar.set(undefined);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.clearStagedAvatar();
  }

  /** Create the group, then close the dialog. */
  confirm() {
    if (this.submitting() || this.avatarUploading()) return;
    const name = this.name().trim();
    if (!name) return;
    this.submitting.set(true);
    const avatar = this.pendingAvatar();
    this.groupService
      .createGroup({
        name,
        avatar,
        description: this.description().trim() || undefined,
      })
      .pipe(finalize(() => this.submitting.set(false)))
      .subscribe({
        next: (res) => {
          if (res.code === 0 && res.data) {
            // TODO: Observe the created conversation through committed server feed;
            // response acceptance must not reconnect the global transport.
            this.dialogRef.close({ groupId: res.data.groupId });
          } else {
            this.toast.warn(translateBizResult(res, this.transloco));
          }
        },
        error: () =>
          this.toast.warn(this.transloco.translate('errors.networkError')),
      });
  }
}
