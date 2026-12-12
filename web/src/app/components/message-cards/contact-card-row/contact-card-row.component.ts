import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { MessageEntryDirective } from '../message-entry.directive';
import type { EntryChange, MessageEntry } from '../../../lib/chat-box/chat-box-scroller';
import { TranslocoPipe } from '@jsverse/transloco';
import { PopupType } from '../../../services/dialog-contracts';
import { DialogService } from '../../../services/dialog.service';
import type { HistoryAnchor } from '../../../services/history-anchor';
import { NavStateMachineService } from '../../../services/nav-state.service';
import type { AvatarView } from '../../user-avatar/avatar-view';
import { AvatarComponent } from '../../user-avatar/avatar.component';
import { UserAvatarType } from '../../user-avatar/model';
import { SnapshotAvatarComponent } from '../../user-avatar/snapshot-avatar.component';
import type { ContactCardMessageItem } from '../chat-item';
import { messageSenderPresentation } from '../message-sender';
import { QuoteBlockComponent } from '../quote-block/quote-block.component';

interface ContactCard {
  account: string;
  domain: string;
  publicKey: string;
  displayName: string;
  bio: string;
  avatar?: string;
}

@Component({
  selector: 'app-msg-contact-card-row',
  host: { '[attr.data-render-id]': 'entry().renderId' },
  standalone: true,
  hostDirectives: [{
    directive: MessageEntryDirective,
    inputs: ['tombs', 'bindingSignal'],
  }],
  imports: [
    AvatarComponent,
    SnapshotAvatarComponent,
    TranslocoPipe,
    QuoteBlockComponent,
  ],
  templateUrl: './contact-card-row.component.html',
  styleUrl: './contact-card-row.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContactCardRowComponent {
  readonly entry = input.required<MessageEntry>();
  readonly selectionMode = input(false);
  readonly selected = computed(() => this.entry().selections.has(this.data().msgId));
  readonly entryChange = output<EntryChange>();
  private readonly tombSubscription = inject(MessageEntryDirective);
  private deleted = false;

  constructor() {
    // TODO: Consume preview-target tombs/updates separately and report fresh previewData
    // through replace; a preview tomb must never remove this referring message.
    this.tombSubscription.tomb.subscribe((seqs) => {
      const entry = this.entry();
      if (this.deleted || !seqs.has(this.data().msgId)) return;
      // Dialog ownership remains with the page; prevent any new card activation.
      this.deleted = true;
      this.entryChange.emit({ kind: 'remove', renderId: entry.renderId });
    });
  }

  private readonly route = inject(DialogService);
  private readonly nav = inject(NavStateMachineService);
  readonly UserAvatarType = UserAvatarType;
  readonly senderView = input<AvatarView>();
  readonly data = input.required<ContactCardMessageItem>();
  readonly quoteJump = output<HistoryAnchor>();
  readonly isShowHead = input(false);
  readonly isGroupStart = input(false);
  readonly sender = messageSenderPresentation(
    this.data,
    this.isShowHead,
    this.senderView,
  );
  readonly side = this.sender.side;
  readonly showAvatar = this.sender.showAvatar;
  readonly showName = this.sender.showName;
  readonly pos = computed(() => (this.isShowHead() ? 'head' : 'body'));
  readonly card = computed<ContactCard | null>(() => {
    try {
      const value = JSON.parse(this.data().text) as Partial<ContactCard>;
      return typeof value.account === 'string' &&
        typeof value.domain === 'string' &&
        value.domain.trim().length > 0 &&
        typeof value.publicKey === 'string' &&
        value.publicKey.trim().length > 0 &&
        typeof value.displayName === 'string' &&
        typeof value.bio === 'string'
        ? (value as ContactCard)
        : null;
    } catch {
      return null;
    }
  });
  readonly isGroupCard = computed(
    () => this.card()?.account.startsWith('!') ?? false,
  );
  readonly cardAvatarType = computed(() =>
    this.isGroupCard() ? UserAvatarType.GROUP : UserAvatarType.OTHER,
  );
  readonly cardDomainSource = computed(() => {
    const card = this.card();
    return card
      ? ({ type: 'snapshot', domain: card.domain } as const)
      : undefined;
  });
  openCard(): void {
    if (this.tombSubscription.bindingSignal().aborted ||
        this.deleted) return;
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
      { scopeThreadId: this.nav.chatThreadId() },
    );
  }
}
