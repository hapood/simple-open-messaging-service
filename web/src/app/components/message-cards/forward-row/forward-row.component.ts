import { Component, computed, ChangeDetectionStrategy, inject } from '@angular/core';
import { NavStateMachineService } from '../../../services/nav-state.service';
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
  private readonly nav = inject(NavStateMachineService);

  open(): void {
    const bundleId = this.card()?.bundleId;
    if (!bundleId || !this.canOpen()) return;
    const { threadId, seq } = this.entry().message;
    this.nav.openForward({ kind: 'forward', rootBundleId: bundleId, bundleId, accessContext: { threadId, seq } });
  }

  readonly card = computed(() => {
    const message = this.entry().message;
    if (message.contentType !== 'FORWARD')
      throw new Error('Expected FORWARD entry');
    return message.content;
  });
}
