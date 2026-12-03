import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EnvironmentInjector,
  OnDestroy,
  createComponent,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ChatBoxScroller } from '../app/lib/chat-box/chat-box-scroller';
import { TextRowComponent } from '../app/components/message-cards/text-row/text-row.component';
import type { TextMessageItem } from '../app/components/message-cards/chat-item';
import { pulseVisibleMention } from '../app/components/message-thread/mention-pulse';
import { FiniteMessageSource } from './finite-message-source';

@Component({
  selector: 'app-message-scene',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button (click)="append()">Receive message</button>
      <button (click)="append(true)">Append self message</button>
      <button (click)="append(false, 'me')">Receive @you</button>
      <button (click)="append(false, 'all')">Receive @everyone</button>
      <button (click)="top()">Read history</button>
      <button (click)="latest()">Back to latest</button>
      <button (click)="jump()">Jump + highlight</button>
      <button (click)="expand()">Expand first mounted message</button>
      <button (click)="compact.set(!compact())">Toggle viewport height</button>
      <button (click)="reset()">Reset window</button>
    </div>
    <p>Scroll upward, then receive a message to inspect anchor preservation. At the bottom, arrivals follow the viewport. Reset opens the real scroll kernel again; it is not a route-entry animation.</p>
    <div #viewport class="viewport" [style.height.px]="compact() ? 320 : 480" tabindex="0" aria-label="Message scroll preview"><div #content class="content"></div></div>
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
      font-size: 13px;
      line-height: 20px;
      color: var(--app-text-muted);
    }
    .viewport {
      height: 480px;
      overflow: auto;
      overflow-anchor: none;
      position: relative;
      background: var(--app-bg);
      border: 1px solid var(--app-border);
      border-radius: 12px;
    }
    .content {
      position: relative;
    }
  `,
})
export class MessageSceneComponent implements AfterViewInit, OnDestroy {
  readonly compact = signal(false);
  private readonly viewport =
    viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly content =
    viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly environmentInjector = inject(EnvironmentInjector);
  private readonly pulses = new Map<HTMLElement, () => void>();
  private source?: FiniteMessageSource;
  private scroller?: ChatBoxScroller<TextMessageItem>;
  ngAfterViewInit() {
    this.reset();
  }
  reset() {
    this.scroller?.destroy();
    this.source?.destroy();
    this.source = new FiniteMessageSource();
    this.scroller = new ChatBoxScroller({
      viewport: this.viewport().nativeElement,
      content: this.content().nativeElement,
      config: { initBatch: 25, mountItem: 20 },
      hooks: {
        createItem: (item, prev) => {
          const ref = createComponent(TextRowComponent, {
            environmentInjector: this.environmentInjector,
          });
          const el = ref.location.nativeElement as HTMLElement;
          let stopPulse = () => {};
          this.pulses.set(el, () => {
            stopPulse();
            stopPulse = pulseVisibleMention(ref.instance.data(), el);
          });
          const update = (next: typeof item, previous: typeof prev) => {
            ref.setInput('data', next.data);
            const head = previous?.data.creator !== next.data.creator;
            ref.setInput('isShowHead', head);
            ref.setInput('isGroupStart', head);
            ref.changeDetectorRef.detectChanges();
          };
          update(item, prev);
          return {
            el,
            update,
            predestory: () => stopPulse(),
            destroy: () => {
              stopPulse();
              this.pulses.delete(el);
              ref.destroy();
            },
          };
        },
      },
      onFullyVisibleEnter: (entries) => {
        for (const entry of entries) this.pulses.get(entry.el)?.();
      },
    });
    this.scroller.bind(this.source);
    void this.scroller.openWindow({ kind: 'latest' });
  }
  append(self = false, mention?: 'me' | 'all') {
    this.source?.append(self, mention);
  }
  expand() {
    const first =
      this.content().nativeElement.querySelector<HTMLElement>('[data-cb-id]');
    if (!first) return;
    const id = Number(first.dataset['cbId']);
    const data = this.source?.expand(id);
    if (data) this.scroller?.mutateItem(id, (item) => ({ ...item, data }));
  }
  top() {
    this.scroller?.scrollToTop();
  }
  latest() {
    void this.scroller?.goToLatest();
  }
  jump() {
    void this.scroller?.smoothScrollToMessage(75, 0, true);
  }
  ngOnDestroy() {
    this.scroller?.destroy();
    this.source?.destroy();
  }
}
