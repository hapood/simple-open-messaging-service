import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ChatAppearanceService } from '../../services/chat-appearance.service';

export interface SkeletonRowTemplate {
  readonly self: boolean;
  readonly group: 'single' | 'head' | 'body' | 'tail';
  readonly height: 40 | 60 | 80;
  readonly widthPercent: number;
}

/**
 * Repeatable bottom-anchored conversation rhythm (oldest → newest inside one cycle).
 * Heights use integer line steps (40px = 1 line, 60px = 2 lines, 80px = 3 lines)
 * and spacing mirrors production timeline tokens (14px group gap, 3px compact gap).
 */
export const SKELETON_PATTERN: readonly SkeletonRowTemplate[] = [
  { self: false, group: 'single', height: 40, widthPercent: 42 },
  { self: true, group: 'head', height: 40, widthPercent: 34 },
  { self: true, group: 'tail', height: 60, widthPercent: 56 },
  { self: false, group: 'head', height: 60, widthPercent: 64 },
  { self: false, group: 'body', height: 80, widthPercent: 72 },
  { self: false, group: 'tail', height: 40, widthPercent: 38 },
  { self: true, group: 'single', height: 60, widthPercent: 50 },
  { self: false, group: 'head', height: 40, widthPercent: 46 },
  { self: false, group: 'tail', height: 60, widthPercent: 60 },
  { self: true, group: 'single', height: 40, widthPercent: 44 },
];

export const SKELETON_GROUP_GAP = 14;
export const SKELETON_COMPACT_GAP = 3;
export const SKELETON_TAIL_GAP = 12;

export interface SkeletonRowSpec extends SkeletonRowTemplate {
  readonly index: number;
  readonly showAvatar: boolean;
  readonly topGap: number;
}

function templateTopGap(row: SkeletonRowTemplate, isFirst: boolean): number {
  if (isFirst) return SKELETON_GROUP_GAP;
  return row.group === 'single' || row.group === 'head'
    ? SKELETON_GROUP_GAP
    : SKELETON_COMPACT_GAP;
}

/** Build enough bottom-anchored rows so total coverage >= height (surplus clips at the top). */
export function buildSkeletonRows(height: number): readonly SkeletonRowSpec[] {
  const target = Math.max(1, height);
  const pickedReversed: SkeletonRowTemplate[] = [];
  let covered = SKELETON_TAIL_GAP;
  const patternLen = SKELETON_PATTERN.length;

  // Walk backward from the newest template so the bottom of the viewport always
  // ends on a valid group boundary ('single' or 'tail'), never an orphaned 'head'.
  let cursor = patternLen - 1;
  while (pickedReversed.length === 0 || covered < target) {
    const template = SKELETON_PATTERN[cursor];
    pickedReversed.push(template);
    const gap =
      template.group === 'single' || template.group === 'head'
        ? SKELETON_GROUP_GAP
        : SKELETON_COMPACT_GAP;
    covered += template.height + gap;
    cursor = (cursor - 1 + patternLen) % patternLen;
  }

  // Ensure we don't slice mid-group at the top boundary so head/tail pairs stay coherent,
  // unless completing the group isn't needed for visual clipping. Completing at most 2 rows
  // guarantees every visible group head has its avatar rail properly aligned.
  while (
    pickedReversed[pickedReversed.length - 1].group !== 'single' &&
    pickedReversed[pickedReversed.length - 1].group !== 'head'
  ) {
    const template = SKELETON_PATTERN[cursor];
    pickedReversed.push(template);
    cursor = (cursor - 1 + patternLen) % patternLen;
  }

  const ordered = pickedReversed.reverse();
  return ordered.map((row, index) => ({
    ...row,
    index,
    showAvatar: row.group === 'single' || row.group === 'head',
    topGap: templateTopGap(row, index === 0),
  }));
}

export function skeletonRowsHeight(rows: readonly SkeletonRowSpec[]): number {
  return (
    rows.reduce((sum, row) => sum + row.topGap + row.height, 0) +
    SKELETON_TAIL_GAP
  );
}

/**
 * Whole-window loading presentation, deliberately outside historical row geometry.
 * Kept transparent so the parent chat surface's wallpaper shines through without
 * background-position seams or flashes on handoff to real messages.
 */
@Component({
  selector: 'app-message-window-skeleton',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="status" role="status">{{ 'common.loading' | transloco }}</span>
    <div #area class="area" aria-hidden="true">
      <div class="rows" [class.show-self-avatar]="showSelfAvatar()">
        @for (row of rows(); track row.index) {
          <div
            class="row"
            [class.self]="row.self"
            [class.other]="!row.self"
            [class.grp-single]="row.group === 'single'"
            [class.grp-head]="row.group === 'head'"
            [class.grp-body]="row.group === 'body'"
            [class.grp-tail]="row.group === 'tail'"
            [style.padding-top.px]="row.topGap"
          >
            @if (!row.self) {
              <div class="avatar-slot">
                @if (row.showAvatar) {
                  <div class="avatar shimmer"></div>
                }
              </div>
            }
            <div
              class="bubble shimmer"
              [style.height.px]="row.height"
              [style.width.%]="row.widthPercent"
            ></div>
            @if (row.self && showSelfAvatar()) {
              <div class="avatar-slot">
                @if (row.showAvatar) {
                  <div class="avatar shimmer"></div>
                }
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      position: absolute;
      inset: 0;
      z-index: 2;
      display: block;
      background: transparent;
      color: var(--app-text);
      pointer-events: none;
    }
    .status {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      line-height: 1px;
    }
    .area {
      position: absolute;
      inset: 0 0 var(--soms-content-bottom-reserve, 0px);
      overflow: hidden;
    }
    .rows {
      position: absolute;
      bottom: 0;
      left: var(--chat-timeline-inset-inline, 16px);
      right: var(--chat-timeline-inset-inline, 16px);
      padding-bottom: 12px;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
    }
    .row {
      box-sizing: border-box;
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }
    .row.other {
      justify-content: flex-start;
    }
    .row.self {
      justify-content: flex-end;
    }
    .avatar-slot {
      flex: 0 0 40px;
      width: 40px;
      min-height: 1px;
    }
    .avatar {
      width: 40px;
      height: 40px;
      border-radius: 20%;
      background-color: var(--im-bubble-other, var(--app-surface));
      box-shadow: var(--chat-message-shadow, 0 1px 0.5px rgba(0, 0, 0, 0.13));
    }
    .bubble {
      flex: 0 0 auto;
      max-width: min(76%, 560px);
      border-radius: 16px;
      box-shadow: var(--chat-message-shadow, 0 1px 0.5px rgba(0, 0, 0, 0.13));
    }
    .row.other .bubble {
      background-color: var(--chat-bubble-incoming, var(--app-surface));
    }
    .row.self .bubble {
      background-color: var(--chat-bubble-outgoing, var(--app-bg-muted));
    }
    /* Match production sender-facing group corners (_row-base.scss). */
    .row.other.grp-head .bubble {
      border-bottom-left-radius: 6px;
    }
    .row.other.grp-body .bubble {
      border-top-left-radius: 6px;
      border-bottom-left-radius: 6px;
    }
    .row.other.grp-tail .bubble {
      border-top-left-radius: 6px;
    }
    .row.self.grp-head .bubble {
      border-bottom-right-radius: 6px;
    }
    .row.self.grp-body .bubble {
      border-top-right-radius: 6px;
      border-bottom-right-radius: 6px;
    }
    .row.self.grp-tail .bubble {
      border-top-right-radius: 6px;
    }
    /* Shared shimmer cadence aligned with avatar-placeholder (1.6s linear, 200% band). */
    .shimmer {
      position: relative;
      overflow: hidden;
    }
    .shimmer::after {
      content: '';
      position: absolute;
      inset: 0;
      background-image: linear-gradient(
        100deg,
        transparent 35%,
        color-mix(in srgb, var(--app-text) 7%, rgba(255, 255, 255, 0.36)) 50%,
        transparent 65%
      );
      background-size: 200% 100%;
      background-repeat: no-repeat;
      animation: msg-skeleton-shimmer 1600ms linear infinite;
    }
    @keyframes msg-skeleton-shimmer {
      from {
        background-position: 200% 0;
      }
      to {
        background-position: -200% 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .shimmer::after {
        animation: none;
      }
    }
  `,
})
export class MessageWindowSkeletonComponent {
  private readonly appearance = inject(ChatAppearanceService);
  readonly showSelfAvatar = computed(() => this.appearance.showSelfAvatar());
  private readonly measuredHeight = signal(0);
  readonly rows = computed(() => buildSkeletonRows(this.measuredHeight()));
  private readonly area = viewChild.required<ElementRef<HTMLElement>>('area');

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const area = this.area().nativeElement;
      const measure = () => {
        const height = area.clientHeight;
        if (height !== this.measuredHeight()) {
          this.measuredHeight.set(height);
        }
      };
      const observer = new ResizeObserver(measure);
      observer.observe(area);
      measure();
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }
}
