import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  signal,
  viewChild,
} from '@angular/core';
import { DateRowComponent } from '../app/components/message-cards/date-row/date-row.component';
import { TextRowComponent } from '../app/components/message-cards/text-row/text-row.component';
import { StickyDateOverlayComponent } from '../app/components/message-cards/sticky-date-overlay/sticky-date-overlay.component';
import {
  unreadDividerOverlapsStickyDate,
  pickStickyDateLabel,
  stickyDateRowOpacity,
  STICKY_DATE_PICK_FUZZ_PX,
  STICKY_DATE_COLLISION_TOP_PX,
  STICKY_DATE_COLLISION_BOTTOM_PX,
} from '../app/lib/sticky-date';
import { message } from './fixtures';
import { createUnreadDivider } from '../app/components/message-cards/unread-divider';

@Component({
  selector: 'app-sticky-date-scene',
  imports: [DateRowComponent, TextRowComponent, StickyDateOverlayComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button (click)="move(180)">Scroll through dates</button
      ><button (click)="reset()">Reset date scene</button>
      <button (click)="collision()">Unread divider collision</button>
      <button (click)="move(60)">Move past unread divider</button>
    </div>
    <p>
      Scroll the finite message window to inspect inline-to-floating date
      handoff. Uses production date components and geometry helpers; this scene
      does not exercise virtual-window trimming. The unread separator uses the
      same DOM factory as production messages.
    </p>
    <div class="stage">
      <div
        #viewport
        class="viewport"
        tabindex="0"
        aria-label="Sticky date scroll preview"
        (scroll)="refresh()"
      >
        @for (day of days; track day.ms) {
          @if ($index === 1) {
            <div #unreadHost></div>
          }
          <app-msg-date-row [ms]="day.ms" />
          @for (row of day.rows; track row.msgId) {
            <app-msg-text-row [data]="row" [isShowHead]="true" />
          }
        }
      </div>
      <app-sticky-date-overlay [label]="label()" />
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .controls {
      display: flex;
      gap: 8px;
    }
    button {
      font: inherit;
      line-height: 20px;
      padding: 8px 12px;
      border: 1px solid var(--app-border);
      border-radius: 8px;
      background: var(--app-surface);
      color: var(--app-text);
      cursor: pointer;
    }
    p {
      line-height: 20px;
      color: var(--app-text-muted);
    }
    .stage {
      position: relative;
      --sd-top: 0px;
      border: 1px solid var(--app-border);
      border-radius: 12px;
      overflow: hidden;
    }
    .viewport {
      height: 360px;
      overflow: auto;
      overflow-anchor: none;
      padding-bottom: 24px;
    }
  `,
})
export class StickyDateSceneComponent implements AfterViewInit {
  private readonly unreadHost =
    viewChild.required<ElementRef<HTMLElement>>('unreadHost');
  ngAfterViewInit() {
    this.unreadHost().nativeElement.append(
      createUnreadDivider('Unread messages'),
    );
  }
  collision() {
    const viewport = this.viewport().nativeElement;
    const divider =
      this.unreadHost().nativeElement.querySelector('.cb-unread-divider')!;
    viewport.scrollTop +=
      divider.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top;
    this.refresh();
  }
  readonly label = signal<string | null>(null);
  private readonly viewport =
    viewChild.required<ElementRef<HTMLElement>>('viewport');
  readonly days = Array.from({ length: 4 }, (_, day) => ({
    ms: 1735727040000 + day * 86400000,
    rows: Array.from({ length: 5 }, (_, index) =>
      message(day * 5 + index + 1, index % 2 === 0),
    ),
  }));
  move(amount: number) {
    this.viewport().nativeElement.scrollTop += amount;
    this.refresh();
  }
  reset() {
    this.viewport().nativeElement.scrollTop = 0;
    this.refresh();
  }
  refresh() {
    const viewport = this.viewport().nativeElement;
    const top = viewport.getBoundingClientRect().top;
    const rows = Array.from(
      viewport.querySelectorAll<HTMLElement>('.msg-date'),
      (element) => ({
        element,
        top: element.getBoundingClientRect().top,
        label: element.textContent?.trim() ?? null,
      }),
    );
    const divider = this.unreadHost()
      .nativeElement.querySelector('.cb-unread-divider')
      ?.getBoundingClientRect();
    const current = unreadDividerOverlapsStickyDate(divider ?? null, top)
      ? null
      : pickStickyDateLabel(rows, top, STICKY_DATE_PICK_FUZZ_PX);
    this.label.set(current);
    for (const row of rows)
      row.element.style.opacity = stickyDateRowOpacity(
        row.top,
        top + STICKY_DATE_COLLISION_TOP_PX,
        top + STICKY_DATE_COLLISION_BOTTOM_PX,
        current !== null,
      ).toFixed(2);
  }
}
