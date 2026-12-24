import { ChangeDetectionStrategy, Component } from '@angular/core';
import { NEVER } from 'rxjs';
import { MessageGroupComponent } from '../app/components/message-thread/message-group.component';
import { TextRowComponent } from '../app/components/message-cards/text-row/text-row.component';
import type { MessageEntry } from '../app/lib/chat-box/chatbox-entry.contract';
import { message } from './fixtures';

@Component({
  selector: 'app-sticky-avatar-scene',
  imports: [MessageGroupComponent, TextRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (group of groups; track group[0].renderId) {
      <app-message-group [first]="group[0]" [last]="group[group.length - 1]">
        @for (row of group; track row.renderId) {
          <app-msg-text-row
            [entry]="row"
            [tombs]="tombs"
            [bindingSignal]="bindingSignal"
          />
        }
      </app-message-group>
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
  readonly groups = Array.from({ length: 4 }, (_, i) => this.rows.slice(i * 8, i * 8 + 8));
}
