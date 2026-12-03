import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EnvironmentInjector,
  OnDestroy,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ChatBoxScroller } from '../app/lib/chat-box/chat-box-scroller';
import type { ChatItemData } from '../app/components/message-cards/chat-item';
import {
  computeRowFlags,
  createMsgCbElement,
} from '../app/components/message-cards/create-item';
import { ChatboxStickyOverlaysComponent } from '../app/components/message-cards/chatbox-sticky-overlays/chatbox-sticky-overlays.component';
import { ChatSurfacePresentation } from '../app/components/message-thread/chat-surface-presentation.service';
import { FiniteWindowSource } from './finite-message-source';
import { message } from './fixtures';

function peer(id: number, name: string): ChatItemData {
  return {
    ...message(id),
    creator: name.toLowerCase(),
    name,
    isSelf: false,
  };
}

@Component({
  selector: 'app-sticky-avatar-scene',
  imports: [ChatboxStickyOverlaysComponent],
  providers: [ChatSurfacePresentation],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button type="button" (click)="move(220)">Scroll through senders</button>
      <button type="button" (click)="trim()">Trim older rows</button>
      <button type="button" (click)="reset()">Reset avatar scene</button>
      <button type="button" (click)="reset(true)">Self message rows</button>
      <button type="button" (click)="toggleSelfAvatar()">
        Toggle self sticky avatar
      </button>
    </div>
    <p>
      Production rows, sticky measurement, and the real trim path. The kernel
      thresholds are preview-sized so this short window can unmount rows; the
      trim decision itself is not simulated.
    </p>
    <output aria-live="polite">Mounted rows: {{ mounted() }}</output>
    <div #container class="stage">
      <div
        #viewport
        class="viewport"
        tabindex="0"
        aria-label="Sticky avatar scroll preview"
      >
        <div #content class="content"></div>
      </div>
      <app-chatbox-sticky-overlays />
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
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
      border: 1px solid var(--app-border);
      border-radius: 12px;
      overflow: hidden;
    }
    .viewport {
      height: 360px;
      overflow: auto;
      overflow-anchor: none;
    }
    .content {
      position: relative;
    }
  `,
})
export class StickyAvatarSceneComponent implements AfterViewInit, OnDestroy {
  private readonly viewport =
    viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly content =
    viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly container =
    viewChild.required<ElementRef<HTMLElement>>('container');
  private readonly overlays = viewChild.required(
    ChatboxStickyOverlaysComponent,
  );
  private readonly environmentInjector = inject(EnvironmentInjector);
  readonly mounted = signal(0);
  readonly showSelfAvatar = signal(false);
  private source?: FiniteWindowSource<ChatItemData>;
  private scroller?: ChatBoxScroller<ChatItemData>;

  ngAfterViewInit() {
    this.reset();
  }

  reset(self = false) {
    this.showSelfAvatar.set(false);
    this.scroller?.destroy();
    this.source?.destroy();
    const names = ['Alex', 'Sam', 'Robin', 'Jordan'];
    this.source = new FiniteWindowSource(
      Array.from({ length: 80 }, (_, index) => {
        const id = index + 1;
        const name = names[Math.floor(index / 6) % names.length];
        return {
          id,
          data: {
            ...peer(id, self ? 'You' : name),
            isSelf: self,
            text: `Virtual window row ${id}. `.repeat(8),
            createdAtMs: 1735727040000 + Math.floor(index / 20) * 86400000,
          },
        };
      }),
    );
    const viewport = this.viewport().nativeElement;
    const content = this.content().nativeElement;
    const container = this.container().nativeElement;
    this.scroller = new ChatBoxScroller({
      viewport,
      content,
      config: {
        initBatch: 80,
        mountItem: 20,
        edge: 120,
        thresholdFloor: 900,
        vhExtra: 200,
        followBottom: false,
      },
      hooks: {
        createItem: (item, prev) => {
          const flags = computeRowFlags(item, prev);
          return createMsgCbElement(
            item,
            flags.isShowHead,
            flags.isGroupStart,
            flags.showDate,
            this.environmentInjector,
          );
        },
      },
      onScroll: () => this.refresh(),
      onViewportPaint: () => this.refresh(),
    });
    this.scroller.bind(this.source);
    void this.scroller.openWindow({ kind: 'start' }).then(() => this.refresh());
    viewport.scrollTop = 0;
  }

  move(amount: number) {
    const viewport = this.viewport().nativeElement;
    viewport.scrollTop += amount;
    viewport.dispatchEvent(new Event('scroll'));
    this.refresh();
  }
  trim() {
    this.move(1400);
  }

  toggleSelfAvatar() {
    this.showSelfAvatar.update((value) => !value);
    this.refresh();
  }

  refresh() {
    const scroller = this.scroller;
    if (!scroller) return;
    this.mounted.set(scroller.getInfo().mounted);
    this.overlays().refresh(
      {
        viewport: this.viewport().nativeElement,
        content: this.content().nativeElement,
        container: this.container().nativeElement,
        scroller,
      },
      this.showSelfAvatar(),
    );
  }

  ngOnDestroy() {
    this.scroller?.destroy();
    this.source?.destroy();
  }
}
