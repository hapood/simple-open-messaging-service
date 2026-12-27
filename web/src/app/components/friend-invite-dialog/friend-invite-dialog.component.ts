import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { finalize } from 'rxjs';
import { abortWork } from '../../services/session/abort-work';
import { translateBizResult } from '../../services/biz-code';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { LayoutService } from '../../services/layout.service';
import { displayUserName, type InviteSubject } from '../../services/model';
import { RelationshipService } from '../../services/relationship.service';
import { DialogActionFooterComponent } from '../dialog-action-footer/dialog-action-footer.component';
import { ModalHeaderComponent } from '../modal-header/modal-header.component';
import { PageHeaderComponent } from '../page-header/page-header.component';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType } from '../user-avatar/model';
import { SnapshotAvatarComponent } from '../user-avatar/snapshot-avatar.component';

@Component({
  selector: 'app-friend-invite-dialog',
  imports: [
    FormsModule,
    MatButtonModule,
    TranslocoPipe,
    SnapshotAvatarComponent,
    DemandAvatarComponent,
    DialogActionFooterComponent,
    ModalHeaderComponent,
    PageHeaderComponent,
  ],
  templateUrl: './friend-invite-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './friend-invite-dialog.component.scss',
})
export class FriendInviteDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'adaptive',
    width: 480,
    height: 460,
  };

  private readonly dialogRef = inject(DialogRef);
  private readonly layout = inject(LayoutService);
  private readonly friendRequests = inject(RelationshipService);
  private readonly transloco = inject(TranslocoService);
  private readonly destroyRef = inject(DestroyRef);

  requestBack(): void { this.cancel(); }

  readonly isCompact = computed(() => this.layout.mode() === 'compact');
  /** Invitation target, not the signed-in account. Fixed for this mounted view. */
  readonly user = input.required<InviteSubject>();
  readonly titleKey = computed(() =>
    this.user().isGroup ? 'friend.joinRequestTitle' : 'friend.inviteDialogTitle',
  );
  readonly primaryActionKey = computed(() =>
    this.sending()
      ? 'friend.sending'
      : this.user().isGroup
        ? 'friend.sendJoinRequest'
        : 'friend.sendRequest',
  );
  readonly profile = computed(() => {
    const user = this.user();
    return 'profile' in user ? user.profile : undefined;
  });
  readonly snapshotAvatar = computed(() => {
    const user = this.user();
    return 'avatar' in user ? user.avatar : undefined;
  });
  /** Embedded views inherit their parent's ref and delegate completion to it. */
  readonly standalone = input(false);
  readonly completed = output<{
    account: string;
    namespaceId: number;
    status: 'OUTGOING_PENDING' | 'FRIEND';
  }>();
  readonly cancelled = output<void>();
  readonly note = signal('');
  readonly sending = signal(false);
  readonly errorText = signal('');
  readonly UserAvatarType = UserAvatarType;
  readonly displayUserName = displayUserName;

  cancel(): void {
    if (this.standalone()) this.dialogRef.close();
    else this.cancelled.emit();
  }

  send(): void {
    if (this.sending() || this.dialogRef.signal.aborted) return;
    const target = this.user();
    this.sending.set(true);
    this.errorText.set('');
    this.friendRequests.requestRelationship({ target, note: this.note() }).pipe(
      abortWork(this.dialogRef.signal),
      // An embedded view may be removed while its parent window remains open.
      // Release its subscription; do not maintain another business lifetime flag.
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.sending.set(false)),
    ).subscribe({
      next: (res) => {
        if (res.code !== 0) {
          this.errorText.set(translateBizResult(res, this.transloco));
          return;
        }
        const threadId = res.data && 'threadId' in res.data ? res.data.threadId : undefined;
        // TODO: Replace inferred status with an explicit command outcome, not a
        // fabricated committed conversation fact.
        const result = {
          account: target.account,
          namespaceId: target.namespaceId,
          status: threadId || res.messageKey === 'friend.msg.alreadyFriends'
            ? 'FRIEND' : 'OUTGOING_PENDING',
        } as const;
        if (this.standalone()) this.dialogRef.close(result);
        else this.completed.emit(result);
      },
      error: () => {
        if (!this.dialogRef.signal.aborted)
          this.errorText.set(this.transloco.translate('friend.error.unknownError'));
      },
    });
  }
}
