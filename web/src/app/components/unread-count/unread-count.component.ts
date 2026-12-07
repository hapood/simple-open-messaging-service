import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Server-owned thread unread state; animation is coordinated by the placed row. */
@Component({
  selector: 'app-unread-count',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.muted]': 'muted()',
    '[class.syncing]': 'value() === -1',
    '[style.visibility]': 'value() === 0 ? "hidden" : null',
  },
  template: `{{ value() === -1 ? '···' : value() > 9999 ? '9999+' : value() }}`,
  styles: `
    :host {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 6px;
      border-radius: 9px;
      background: var(--app-selected);
      color: var(--app-text-secondary);
      font-size: 11px;
      font-weight: 600;
      line-height: 18px;
      font-variant-numeric: tabular-nums;
      vertical-align: middle;
    }
    :host(.muted) {
      background: var(--app-bg-muted);
      color: var(--app-text-muted);
    }
    :host(.syncing) {
      animation: syncing 1800ms ease-in-out infinite;
    }
    @keyframes syncing {
      50% {
        opacity: 0.45;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      :host(.syncing) {
        animation: none;
      }
    }
  `,
})
export class UnreadCountComponent {
  readonly value = input.required<number>();
  readonly muted = input(false);
}
