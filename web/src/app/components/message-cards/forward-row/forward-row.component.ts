import { Component, computed, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { CardRow } from '../card-row';
import { MessageEntryDirective } from '../message-entry.directive';
import { ForwardCardContentComponent } from './forward-content.component';

@Component({
  selector: 'app-msg-forward-row',
  standalone: true,
  hostDirectives: [
    { directive: MessageEntryDirective, inputs: ['tombs', 'bindingSignal'] },
  ],
  imports: [DatePipe, ForwardCardContentComponent],
  templateUrl: './forward-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forward-row.component.scss',
})
export class ForwardRowComponent extends CardRow {
  readonly card = computed(() => {
    const message = this.entry().message;
    if (message.contentType !== 'FORWARD')
      throw new Error('Expected FORWARD entry');
    return message.content;
  });
}
