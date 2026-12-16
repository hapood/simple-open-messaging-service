import {
  Component,
  computed,
  input,
  inject,
  output,
  ChangeDetectionStrategy,
} from '@angular/core';
import { MessageEntryDirective } from '../message-entry.directive';
import type { EntryChange, MessageEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { TranslocoPipe } from '@jsverse/transloco';
import { AvatarComponent } from '../../user-avatar/avatar.component';
import type { AvatarView } from '../../user-avatar/avatar-view';
import { messageSenderPresentation } from '../message-sender';
import type { ForwardMessageItem } from '../chat-item';
import { QuoteBlockComponent } from '../quote-block/quote-block.component';
import type { HistoryAnchor } from '../../../services/history-anchor';
import { parseForwardCard } from './forward-card';

@Component({
  selector: 'app-msg-forward-row',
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
  templateUrl: './forward-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forward-row.component.scss',
})
export class ForwardRowComponent {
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
      // The card owns no transport; nested view resources end with its removal.
      this.deleted = true;
      this.entryChange.emit({ kind: 'remove', renderId: entry.renderId });
    });
  }

  readonly senderView = input<AvatarView>();
  readonly data = input.required<ForwardMessageItem>();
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
  readonly card = computed(() => parseForwardCard(this.data().text));
}
