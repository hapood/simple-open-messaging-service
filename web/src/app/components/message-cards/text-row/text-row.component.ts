import {
  Component,
  computed,
  inject,
  ChangeDetectionStrategy,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { MessageEntryDirective } from '../message-entry.directive';
import { CardRow } from '../card-row';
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
  imports: [DatePipe],
  templateUrl: './text-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './text-row.component.scss',
})
export class TextRowComponent extends CardRow {
  readonly text = computed(() => {
    const message = this.entry().message;
    if (message.contentType !== 'PURE_TEXT')
      throw new Error('Expected PURE_TEXT entry');
    return message.content?.text ?? '';
  });
  readonly segments = computed(() => parseMessageEntities(this.text()));
  private readonly linkCards = inject(LinkCardService);
  private readonly externalLinks = inject(ExternalLinkService);
  private readonly dialogs = inject(DialogService);
  readonly link = computed(() => this.linkCards.matchFirst(this.text()));

  async openLink(event: MouseEvent): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    const link = this.link();
    if (link && this.canOpen())
      await this.externalLinks.open(link.url, this.dialogs);
  }
}
