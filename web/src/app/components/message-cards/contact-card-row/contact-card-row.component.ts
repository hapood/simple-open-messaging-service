import {
  Component,
  inject,
  computed,
  ChangeDetectionStrategy,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { CardRow } from '../card-row';
import { MessageEntryDirective } from '../message-entry.directive';
import { DemandAvatarComponent } from '../../user-avatar/demand-avatar.component';
import { ContactCardContentComponent } from './contact-card-content.component';
import { PopupType } from '../../../services/dialog-contracts';
import { DialogService } from '../../../services/dialog.service';

@Component({
  selector: 'app-msg-contact-card-row',
  standalone: true,
  hostDirectives: [
    { directive: MessageEntryDirective, inputs: ['tombs', 'bindingSignal'] },
  ],
  imports: [DemandAvatarComponent, DatePipe, ContactCardContentComponent],
  templateUrl: './contact-card-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './contact-card-row.component.scss',
})
export class ContactCardRowComponent extends CardRow {
  readonly card = computed(() => {
    const message = this.entry().message;
    if (message.contentType !== 'CONTACT_CARD')
      throw new Error('Expected CONTACT_CARD entry');
    return message.content;
  });
  private readonly route = inject(DialogService);
  openCard(): void {
    if (!this.canOpen()) return;
    const card = this.card();
    if (!card) return;
    this.route.popupDlg(
      PopupType.FRIEND_REQUESTS,
      {
        initialTab: 'add',
        initialAddress: {
          account: card.account,
          domain: card.domain,
          publicKey: card.publicKey,
        },
      },
      undefined,
    );
  }
}
