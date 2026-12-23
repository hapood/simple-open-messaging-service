import { ChangeDetectionStrategy, Component } from '@angular/core';
import { NEVER } from 'rxjs';
import { TextRowComponent } from '../app/components/message-cards/text-row/text-row.component';
import type { MessageEntry } from '../app/lib/chat-box/chatbox-entry.contract';
import { message } from './fixtures';

@Component({
  selector: 'app-sticky-avatar-scene',
  imports: [TextRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (row of rows; track row.renderId) {
      <app-msg-text-row
        [entry]="row"
        [tombs]="tombs"
        [bindingSignal]="bindingSignal"
      />
    }
  `,
  styles: `
    :host {
      display: block;
      height: 640px;
      overflow: auto;
    }
  `,
})
export class StickyAvatarSceneComponent {
  readonly tombs = NEVER;
  readonly bindingSignal = new AbortController().signal;
  readonly rows = Array.from({ length: 32 }, (_, i): MessageEntry => {
    const row = message(i + 1, i % 16 >= 8);
    const start = i % 8 === 0;
    return {
      ...row,
      view: {
        ...row.view,
        isShowHead: start,
        hasAvatarColumn: true,
        isGroupStart: start,
        groupPosition: start ? 'head' : i % 8 === 7 ? 'tail' : 'body',
      },
    };
  });
}
