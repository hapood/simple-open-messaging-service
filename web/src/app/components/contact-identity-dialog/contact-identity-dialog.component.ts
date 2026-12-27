import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { AvatarProfileRef } from '../../services/avatar-profile-ref';
import { PopupType } from '../../services/dialog-contracts';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { DialogService } from '../../services/dialog.service';
import { LocalDomainService } from '../../services/local-domain.service';
import type { ProfileUserRef } from '../../services/model';
import { NavStateMachineService } from '../../services/nav-state.service';
import { UserService } from '../../services/user.service';
import { DialogActionFooterComponent } from '../dialog-action-footer/dialog-action-footer.component';
import { ModalHeaderComponent } from '../modal-header/modal-header.component';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType } from '../user-avatar/model';

export interface ContactIdentityDialogData {
  userId?: number;
  account: string;
  name: string;
  /** Pinned profile reference; the avatar renders through the demand pipeline. */
  profile: AvatarProfileRef;
  bio: string;
  domain: string;
  /** Resolved identity coordinate. Fixed address snapshots enter the address-query flow instead. */
  namespaceId: number;
  friendThreadId?: number;
  groupThreadId?: number;
  relationship?: RelationshipState;
}

export type RelationshipState =
  | 'SELF'
  | 'NONE'
  | 'OUTGOING_PENDING'
  | 'INCOMING_PENDING'
  | 'FRIEND';

@Component({
  providers: [LocalDomainService],
  selector: 'app-contact-identity-dialog',
  standalone: true,
  imports: [
    DemandAvatarComponent,
    TranslocoPipe,
    ModalHeaderComponent,
    DialogActionFooterComponent,
  ],
  templateUrl: './contact-identity-dialog.component.html',
  styleUrl: './contact-identity-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContactIdentityDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
  };

  private readonly dialogRef = inject(DialogRef);

  requestBack(): void { this.cancel(); }

  private readonly route = inject(DialogService);
  private readonly nav = inject(NavStateMachineService);
  private readonly userService = inject(UserService);
  private readonly localDomain = inject(LocalDomainService);
  readonly identity = input.required<ContactIdentityDialogData>();
  readonly relationship = signal<RelationshipState | undefined>(undefined);
  readonly effectiveRelationship = computed(
    () =>
      this.relationship() ??
      this.identity().relationship ??
      (this.identity().friendThreadId === undefined ? 'NONE' : 'FRIEND'),
  );
  readonly isGroup = computed(() => this.identity().account.startsWith('!'));
  readonly avatarType = computed(() =>
    this.isGroup() ? UserAvatarType.GROUP : UserAvatarType.OTHER,
  );
  readonly displayDomain = computed(() => this.identity().domain);
  readonly isLocalDomain = computed(
    () => this.identity().domain === this.localDomain.domain(),
  );
  readonly actionKey = computed(() => {
    const identity = this.identity();
    if (this.isGroup())
      return identity.groupThreadId === undefined
        ? 'friend.joinGroup'
        : 'contactCard.enterGroup';
    switch (this.effectiveRelationship()) {
      case 'SELF':
        return null;
      case 'OUTGOING_PENDING':
        return 'friend.addAction';
      case 'INCOMING_PENDING':
        return 'friend.reviewRequest';
      case 'FRIEND':
        return 'profile.openChat';
      default:
        return 'friend.addAction';
    }
  });

  constructor() {
    effect(() => {
      const identity = this.identity();
      // Group submission does not use an inbox scan as duplicate protection.
      if (this.isGroup()) return;
      if (
        identity.relationship === 'SELF' ||
        identity.friendThreadId !== undefined
      )
        return;
      void this.userService
        .localRelationship({
          id: identity.userId ?? 0,
          account: identity.account,
          namespaceId: identity.namespaceId,
        })
        .then((state) => this.relationship.set(state));
    });
  }

  cancel(): void {
    this.dialogRef.close();
  }

  act(): void {
    const identity = this.identity();
    const threadId = this.isGroup()
      ? identity.groupThreadId
      : identity.friendThreadId;
    if (threadId !== undefined) {
      this.dialogRef.close();
      this.nav.openChat(threadId, { intent: 'tab' });
      return;
    }
    if (this.effectiveRelationship() === 'FRIEND') {
      // TODO: Submit an open-conversation intent by account/namespace identity.
      // Resolve the conversation in the navigation owner and show an error if not
      // found; never pre-disable the button or fall back to a friend application.
      return;
    }
    if (this.isGroup()) {
      this.openGroupJoinRequest(identity);
      return;
    }
    if (this.effectiveRelationship() === 'INCOMING_PENDING') {
      this.dialogRef.close();
      this.route.popupDlg(PopupType.FRIEND_REQUESTS, {
        initialTab: 'pending',
      });
      return;
    }
    this.dialogRef.close();
    this.route.popupDlg(PopupType.FRIEND_REQUESTS, {
      initialUser: {
        id: identity.namespaceId === 0 ? (identity.userId ?? 0) : 0,
        account: identity.account,
        name: identity.name,
        profile: identity.profile,
        bio: identity.bio ?? '',
        domain: identity.domain,
        namespaceId: identity.namespaceId,
        isGroup: false,
      },
    });
  }

  private openGroupJoinRequest(identity: ContactIdentityDialogData): void {
    const open = (user: ProfileUserRef) => {
      this.dialogRef.close();
      this.route.popupDlg(PopupType.FRIEND_INVITE, { user, standalone: true });
    };
    const user: ProfileUserRef = {
      id: identity.userId ?? 0,
      account: identity.account,
      name: identity.name,
      profile: identity.profile,
      bio: identity.bio ?? '',
      domain: identity.domain,
      isGroup: true,
      namespaceId: identity.namespaceId,
    };
    open(user);
  }
}
