import {
  Component,
  computed,
  inject,
  input,
  output,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { TextMessageItem } from '../chat-item';
import { MessageEntryDirective } from '../message-entry.directive';
import type { EntryChange, MessageEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { AvatarComponent } from '../../user-avatar/avatar.component';
import type { AvatarView } from '../../user-avatar/avatar-view';
import { messageSenderPresentation } from '../message-sender';
import { QuoteBlockComponent } from '../quote-block/quote-block.component';
import { LinkCardService } from '../../../services/link-card.service';
import { ExternalLinkService } from '../../../services/external-link.service';
import { DialogService } from '../../../services/dialog.service';
import type { HistoryAnchor } from '../../../services/history-anchor';

/**
 * Plain-text message row (WhatsApp style: avatar + name + bubble + tail + bottom-right timestamp).
 *
 * standalone + Emulated encapsulation. Grouping (avatar/name/rounded corners/inter-group spacing) is driven
 * by the isShowHead/isGroupStart inputs and finalized in one pass at render time. Shared visual rules live in
 * _row-base.scss (@use).
 *
 * Dates are independent Entries; this row never embeds a date separator.
 */
@Component({
  selector: 'app-msg-text-row',
  host: { '[attr.data-render-id]': 'entry().renderId' },
  standalone: true,
  hostDirectives: [{
    directive: MessageEntryDirective,
    inputs: ['tombs', 'bindingSignal'],
  }],
  imports: [
    AvatarComponent,
    TranslocoPipe,
    QuoteBlockComponent,
  ],
  templateUrl: './text-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './text-row.component.scss',
})
export class TextRowComponent {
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
      // No component-owned request or media resource survives this text message.
      this.deleted = true;
      this.entryChange.emit({ kind: 'remove', renderId: entry.renderId });
    });
  }

  private readonly linkCards = inject(LinkCardService);
  private readonly externalLinks = inject(ExternalLinkService);
  private readonly dialogs = inject(DialogService);
  readonly senderView = input<AvatarView>();
  readonly data = input.required<TextMessageItem>();
  /** Group head (shows avatar + other party's name) / mid-group. */
  readonly isShowHead = input(false);
  /** New group head on a sender change (inter-group padding-top). */
  readonly isGroupStart = input(false);
  /** Whether a date-separator pill should render above this row (it is the first message of its day). */

  readonly sender = messageSenderPresentation(
    this.data,
    this.isShowHead,
    this.senderView,
  );
  readonly side = this.sender.side;
  readonly showAvatar = this.sender.showAvatar;
  readonly showName = this.sender.showName;
  readonly pos = computed(() => (this.isShowHead() ? 'head' : 'body'));

  readonly quoteJump = output<HistoryAnchor>();

  readonly linkCard = computed(() =>
    this.data().contentType === 'PURE_TEXT'
      ? this.linkCards.matchFirst(this.data().text)
      : null,
  );
  readonly linkTextParts = computed(() => {
    const card = this.linkCard();
    const text = this.data().text;
    if (!card) return null;
    return {
      before: text.slice(0, card.start),
      url: text.slice(card.start, card.end),
      after: text.slice(card.end),
    };
  });

  /** Keep the URL as a real anchor for accessibility/copying, but route activation through the
   * shared navigation policy so non-web schemes require explicit confirmation. */
  async openLink(event: MouseEvent): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (this.tombSubscription.bindingSignal().aborted ||
        this.deleted) return;
    const card = this.linkCard();
    if (card) await this.externalLinks.open(card.url, this.dialogs);
  }
}
