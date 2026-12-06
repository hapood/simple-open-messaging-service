import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { FlipCountComponent } from '../message-header/flip-count.component';

/** Red unread pill shared by the thread list, back button, and scroll-to-latest control. */
@Component({
  selector: 'app-unread-count',
  imports: [FlipCountComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.muted]': 'muted()',
  },
  template: `<app-flip-count [height]="20" [value]="value()" />`,
  styles: `
    :host {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 20px;
      height: 20px;
      padding: 0 6px;
      border-radius: 10px;
      background: var(--app-unread);
      color: var(--app-on-unread);
      font-size: 12px;
      font-weight: 600;
      line-height: 20px;
      font-variant-numeric: tabular-nums;
      vertical-align: middle;
    }
    :host(.muted) {
      background: var(--app-bg-muted);
      color: var(--app-text-muted);
      box-shadow: inset 0 0 0 1px var(--app-border-strong);
    }
  `,
})
export class UnreadCountComponent {
  readonly value = input.required<number | string>();
  /** Thread-list only. Other surfaces must leave this false. */
  readonly muted = input(false);
}
