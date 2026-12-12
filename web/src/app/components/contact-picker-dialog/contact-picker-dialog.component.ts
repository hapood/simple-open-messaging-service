import { ChangeDetectionStrategy,Component,inject } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ConversationListService } from '../../services/conversation-list.service';
import { DIALOG_REF,DialogLifecycle } from '../../services/dialog-lifecycle';
import { displayThreadName,type ConversationItem } from '../../services/model';

import { conversationAvatarProfile } from '../../services/avatar-profile-ref';
import {
conversationAvatarAccount,
conversationAvatarNamespaceId,
conversationAvatarType,
} from '../user-avatar/conversation-avatar.util';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';

@Component({
  selector: 'app-contact-picker-dialog',
  standalone: true,
  imports: [DemandAvatarComponent, TranslocoPipe],
  templateUrl: './contact-picker-dialog.component.html',
  styleUrl: './contact-picker-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContactPickerDialogComponent implements DialogLifecycle {
  private readonly dialogRef = inject(DIALOG_REF);

  requestBack(): void { this.dialogRef.close(); }

  private readonly conversations = inject(ConversationListService);
  readonly items = this.conversations.items;
  readonly displayName = displayThreadName;
  readonly avatarType = conversationAvatarType;
  readonly avatarAccount = conversationAvatarAccount;
  readonly avatarNamespaceId = conversationAvatarNamespaceId;
  readonly avatarProfile = conversationAvatarProfile;

  /** Selection is immediate: the preview uses already-materialized thread display
   *  fields, and the server freezes the authoritative card (address, root key,
   *  avatar) from the pinned target when the message is sent. Identity
   *  verification belongs to the add-friend flow, not this picker. */
  choose(item: ConversationItem): void {
    this.dialogRef.close({
      target: {
        account: item.account,
        namespaceId: item.publisherNamespaceId,
        profileRev: item.profileRev,
      },
      account: item.account,
      name: this.displayName(item),
      bio: item.profile.bio ?? '',
    });
  }
}
