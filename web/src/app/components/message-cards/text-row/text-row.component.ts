import {
  Component,
  computed,
  inject,
  input,
  output,
  ChangeDetectionStrategy,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { MessageEntryDirective } from '../message-entry.directive';
import type {
  EntryChange,
  MessageEntry,
} from '../../../lib/chat-box/chatbox-entry.contract';
import { DemandAvatarComponent } from '../../user-avatar/demand-avatar.component';
import { messageAuthorAvatarProfile } from '../../../services/avatar-profile-ref';
import { UserAvatarType } from '../../user-avatar/model';
import { parseMessageEntities } from '../../../lib/message-entity';
import { LinkCardService } from '../../../services/link-card.service';
import { ExternalLinkService } from '../../../services/external-link.service';
import { DialogService } from '../../../services/dialog.service';

/** Decoded text consumer. No source-projected display DTO or unsanitized HTML. */
@Component({
  selector: 'app-msg-text-row',
  standalone: true,
  hostDirectives: [
    { directive: MessageEntryDirective, inputs: ['tombs', 'bindingSignal'] },
  ],
  imports: [DemandAvatarComponent, DatePipe],
  templateUrl: './text-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './text-row.component.scss',
})
export class TextRowComponent {
  readonly entry = input.required<MessageEntry>();
  readonly selectionMode = input(false);
  readonly entryChange = output<EntryChange>();
  readonly selected = computed(() =>
    this.entry().selections().has(this.entry().message.seq),
  );
  readonly profile = computed(() =>
    messageAuthorAvatarProfile(this.entry().message),
  );
  readonly avatarType = computed(() =>
    this.entry().view.isSelf ? UserAvatarType.SELF : UserAvatarType.OTHER,
  );
  readonly side = computed(() => (this.entry().view.isSelf ? 'self' : 'other'));
  readonly text = computed(() => {
    const message = this.entry().message;
    if (message.contentType !== 'PURE_TEXT')
      throw new Error('Expected PURE_TEXT entry');
    return message.content?.text ?? '';
  });
  readonly segments = computed(() => parseMessageEntities(this.text()));
  private readonly tombs = inject(MessageEntryDirective);
  private readonly linkCards = inject(LinkCardService);
  private readonly externalLinks = inject(ExternalLinkService);
  private readonly dialogs = inject(DialogService);
  readonly link = computed(() => this.linkCards.matchFirst(this.text()));

  constructor() {
    this.tombs.tomb.subscribe((tombs) => {
      const entry = this.entry();
      if (tombs.has(entry.message.seq))
        this.entryChange.emit({ kind: 'remove', renderId: entry.renderId });
    });
  }

  async openLink(event: MouseEvent): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    const link = this.link();
    if (link && !this.tombs.bindingSignal().aborted)
      await this.externalLinks.open(link.url, this.dialogs);
  }
}
