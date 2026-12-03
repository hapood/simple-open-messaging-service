import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EnvironmentInjector,
  OnDestroy,
  createComponent,
  inject,
  viewChild,
} from '@angular/core';
import {
  ChatBoxScroller,
  type CbItem,
} from '../app/lib/chat-box/chat-box-scroller';
import type {
  ChatItemData,
  ImageMedia,
  MediaMessageItem,
} from '../app/components/message-cards/chat-item';
import {
  absorbAlbumTail,
  mergeAlbumItemsAtBoundary,
} from '../app/components/message-cards/merge-items';
import { MediaRowComponent } from '../app/components/message-cards/media-row/media-row.component';
import { TextRowComponent } from '../app/components/message-cards/text-row/text-row.component';
import { message } from './fixtures';
import { FiniteWindowSource } from './finite-message-source';

const preview =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#bfd4d0"/></svg>',
  );

function imageMessage(id: number, portrait = false): CbItem<MediaMessageItem> {
  const image: ImageMedia = {
    kind: 'image',
    src: preview,
    name: `Image ${id}.svg`,
    size: 1024,
    mimeType: 'image/svg+xml',
    senderName: 'Alex',
    sentAt: 1735727040000,
    msgId: id,
    w: portrait ? 360 : 640,
    h: portrait ? 640 : 360,
  };
  return {
    id,
    data: {
      ...message(id),
      contentType: 'IMAGE',
      images: [image],
      file: null,
    },
  };
}

class AlbumWindowSource extends FiniteWindowSource<ChatItemData> {
  constructor() {
    super([
      ...Array.from({ length: 12 }, (_, index) => ({
        id: index + 1,
        data: message(index + 1),
      })),
      imageMessage(13),
    ]);
  }
  appendImage() {
    this.pushLive([imageMessage(this.rows.length + 1, true)]);
  }
}

@Component({
  selector: 'app-album-scroll-scene',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button type="button" (click)="append()">Append album image</button>
      <button type="button" (click)="history()">Read above the album</button>
      <button type="button" (click)="latest()">Back to latest</button>
      <button type="button" (click)="reset()">Reset album window</button>
    </div>
    <p>
      New images arrive as separate messages. Production merge and absorb hooks
      fold them into the mounted album, then the scroll kernel measures the new
      height. This is not a pre-merged grid resize.
    </p>
    <div
      #viewport
      class="viewport"
      tabindex="0"
      aria-label="Album growth scroll preview"
    >
      <div #content class="content"></div>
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
    .viewport {
      height: 420px;
      overflow: auto;
      overflow-anchor: none;
      position: relative;
      border: 1px solid var(--app-border);
      border-radius: 12px;
      background: var(--app-bg);
    }
    .content {
      position: relative;
    }
  `,
})
export class AlbumScrollSceneComponent implements AfterViewInit, OnDestroy {
  private readonly viewport =
    viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly content =
    viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly environmentInjector = inject(EnvironmentInjector);
  private source?: AlbumWindowSource;
  private scroller?: ChatBoxScroller<ChatItemData>;

  ngAfterViewInit() {
    this.reset();
  }

  reset() {
    this.scroller?.destroy();
    this.source?.destroy();
    this.source = new AlbumWindowSource();
    this.scroller = new ChatBoxScroller({
      viewport: this.viewport().nativeElement,
      content: this.content().nativeElement,
      config: { initBatch: 25, mountItem: 20, followBottom: true },
      hooks: {
        mergeItems: (items) => mergeAlbumItemsAtBoundary(items, null),
        absorbTail: absorbAlbumTail,
        createItem: (item, prev) => {
          const media =
            item.data.type === 'msg' && item.data.contentType === 'IMAGE';
          const ref = media
            ? createComponent(MediaRowComponent, {
                environmentInjector: this.environmentInjector,
              })
            : createComponent(TextRowComponent, {
                environmentInjector: this.environmentInjector,
              });
          const update = (next: typeof item, previous: typeof prev) => {
            ref.setInput('data', next.data);
            const head =
              previous?.data.type !== 'msg' ||
              next.data.type !== 'msg' ||
              previous.data.creator !== next.data.creator;
            ref.setInput('isShowHead', head);
            ref.setInput('isGroupStart', head);
            ref.changeDetectorRef.detectChanges();
          };
          update(item, prev);
          return {
            el: ref.location.nativeElement,
            update,
            predestory: () => {},
            destroy: () => ref.destroy(),
          };
        },
      },
    });
    this.scroller.bind(this.source);
    void this.scroller.openWindow({ kind: 'latest' });
  }

  append() {
    this.source?.appendImage();
  }
  history() {
    const viewport = this.viewport().nativeElement;
    viewport.scrollTop = Math.max(0, viewport.scrollTop - 260);
    viewport.dispatchEvent(new Event('scroll'));
  }
  latest() {
    void this.scroller?.goToLatest();
  }
  ngOnDestroy() {
    this.scroller?.destroy();
    this.source?.destroy();
  }
}
