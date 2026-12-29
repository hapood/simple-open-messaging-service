import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { Observable } from 'rxjs';
import type { GalleryOpenIntent } from '../gallery-viewer/gallery-open-request';
import type {
  EntryChange,
  MessageEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { ContactCardRowComponent } from './contact-card-row/contact-card-row.component';
import { ForwardRowComponent } from './forward-row/forward-row.component';
import { LinkRowComponent } from './link-row/link-row.component';
import { MediaRowComponent } from './media-row/media-row.component';
import type { MessageTombs } from './message-entry.directive';
import { MessageMenuDirective } from './message-menu.directive';
import { SystemRowComponent } from './system-row/system-row.component';
import { TextRowComponent } from './text-row/text-row.component';

@Component({
  selector: 'app-message-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  imports: [
    MessageMenuDirective,
    SystemRowComponent,
    TextRowComponent,
    LinkRowComponent,
    ContactCardRowComponent,
    ForwardRowComponent,
    MediaRowComponent,
  ],
  template: `
    @let row = entry();
    @switch (row.message.contentType) {
      @case ('SYSTEM') {
        <app-msg-system-row
          [messageMenu]="row"
          [selecting]="selectionMode()"
          (menuSelection)="selectionChange.emit($event)"
          (menuForward)="forward.emit($event)"
          (menuQuote)="quote.emit($event)"
          [entry]="row"
          [selectionMode]="selectionMode()"
          [tombs]="tombs()"
          [bindingSignal]="bindingSignal()"
          (entryChange)="entryChange.emit($event)"
        />
      }
      @case ('PURE_TEXT') {
        <app-msg-text-row
          [messageMenu]="row"
          [selecting]="selectionMode()"
          (menuSelection)="selectionChange.emit($event)"
          (menuForward)="forward.emit($event)"
          (menuQuote)="quote.emit($event)"
          [entry]="row"
          [selectionMode]="selectionMode()"
          [tombs]="tombs()"
          [bindingSignal]="bindingSignal()"
          (entryChange)="entryChange.emit($event)"
        />
      }
      @case ('LINK') {
        <app-msg-link-row
          [messageMenu]="row"
          [selecting]="selectionMode()"
          (menuSelection)="selectionChange.emit($event)"
          (menuForward)="forward.emit($event)"
          (menuQuote)="quote.emit($event)"
          [entry]="row"
          [selectionMode]="selectionMode()"
          [tombs]="tombs()"
          [bindingSignal]="bindingSignal()"
          (entryChange)="entryChange.emit($event)"
        />
      }
      @case ('CONTACT_CARD') {
        <app-msg-contact-card-row
          [messageMenu]="row"
          [selecting]="selectionMode()"
          (menuSelection)="selectionChange.emit($event)"
          (menuForward)="forward.emit($event)"
          (menuQuote)="quote.emit($event)"
          [entry]="row"
          [selectionMode]="selectionMode()"
          [tombs]="tombs()"
          [bindingSignal]="bindingSignal()"
          (entryChange)="entryChange.emit($event)"
        />
      }
      @case ('FORWARD') {
        <app-msg-forward-row
          [messageMenu]="row"
          [selecting]="selectionMode()"
          (menuSelection)="selectionChange.emit($event)"
          (menuForward)="forward.emit($event)"
          (menuQuote)="quote.emit($event)"
          [entry]="row"
          [selectionMode]="selectionMode()"
          [tombs]="tombs()"
          [bindingSignal]="bindingSignal()"
          (entryChange)="entryChange.emit($event)"
        />
      }
      @default {
        <app-msg-media-row
          [messageMenu]="row"
          [selecting]="selectionMode()"
          (menuSelection)="selectionChange.emit($event)"
          (menuForward)="forward.emit($event)"
          (menuQuote)="quote.emit($event)"
          [entry]="row"
          [selectionMode]="selectionMode()"
          [tombs]="tombs()"
          [bindingSignal]="bindingSignal()"
          (selectionChange)="selectionChange.emit($event)"
          (openGallery)="openGallery.emit($event)"
          (entryChange)="entryChange.emit($event)"
        />
      }
    }
  `,
})
export class MessageRowComponent {
  readonly entry = input.required<MessageEntry>();
  readonly selectionMode = input.required<boolean>();
  readonly tombs = input.required<Observable<MessageTombs>>();
  readonly bindingSignal = input.required<AbortSignal>();
  readonly entryChange = output<EntryChange>();
  readonly selectionChange = output<readonly number[]>();
  readonly forward = output<readonly number[]>();
  readonly quote = output<number>();
  readonly openGallery = output<GalleryOpenIntent>();
}
