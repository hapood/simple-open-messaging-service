import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { NEVER } from 'rxjs';
import { MessageRowComponent } from '../app/components/message-cards/message-row.component';
import type { MessageEntry } from '../app/lib/chat-box/chatbox-entry.contract';
import { message } from './fixtures';

@Component({
  selector: 'app-message-scene',
  imports: [MessageRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (row of rows(); track row.renderId) {
      <app-message-row
        [entry]="row"
        [selectionMode]="false"
        [tombs]="tombs"
        [bindingSignal]="bindingSignal"
      />
    }
  `,
  styles: `
    :host {
      display: block;
      max-height: 640px;
      overflow: auto;
    }
  `,
})
export class MessageSceneComponent {
  readonly entry = input<MessageEntry>();
  readonly rows = computed(() => {
    const entry = this.entry();
    return entry
      ? [entry]
      : Array.from({ length: 20 }, (_, i) => message(i + 1, i % 2 === 1));
  });
  readonly tombs = NEVER;
  readonly bindingSignal = new AbortController().signal;
}
