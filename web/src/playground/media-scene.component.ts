import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { MediaRowComponent } from '../app/components/message-cards/media-row/media-row.component';
import { NEVER } from 'rxjs';
import type { GalleryEntry } from '../app/components/message-cards/media-content';
import { toggleSelectedSeqs } from '../app/lib/chat-box/message-selection';
import {
  parseSourceMessage,
  type SourceMessage,
} from '../app/components/message-thread/source-message';
import type {
  AlbumEntry,
  EntryView,
  MessageEntry,
} from '../app/lib/chat-box/chatbox-entry.contract';
import { MediaDownloadOverlayComponent } from '../app/components/message-cards/media-row/media-download-overlay.component';
import { MediaThumbnailComponent } from '../app/components/message-cards/media-row/media-thumbnail.component';
import type { MediaFileProgress } from '../app/services/media-file-progress.service';

const preview =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#bfd4d0"/><circle cx="470" cy="90" r="42" fill="#fff2b2"/><path d="M0 360V280L170 100L380 360M180 360L410 160L640 360" fill="#52756d"/></svg>',
  );

@Component({
  selector: 'app-media-scene',
  imports: [
    MediaDownloadOverlayComponent,
    MediaThumbnailComponent,
    MediaRowComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button (click)="showImages(1)">Single image</button>
      <button (click)="showImages(3)">Three-image album</button>
      <button (click)="showImages(8)">Eight-image album</button>
      <button (click)="showImages(Math.min(12, count() + 1))">
        Append album image
      </button>
      <button (click)="portrait.set(!portrait())">
        Change image aspect ratios
      </button>
      <button (click)="self.set(!self())">Self / peer media</button>
      <button (click)="resetPreview(); gallery.set(!gallery())">
        Album / gallery card
      </button>
      <button (click)="resetPreview(); mixed.set(!mixed())">
        Mixed media album
      </button>
      <button
        [attr.aria-pressed]="selectionMode()"
        (click)="selectionMode.set(!selectionMode())"
      >
        {{ selectionMode() ? 'Exit selection mode' : 'Select media' }}
      </button>
      <button (click)="clearSelection()">Clear selection</button>
    </div>
    <p>
      Click an image to inspect its navigation coordinates. In selection mode,
      click cells to select or deselect them. Compare an album of separate
      messages with a gallery carried by one message.
    </p>
    <div class="album-preview">
      <app-msg-media-row
        [entry]="entry()"
        [tombs]="tombs"
        [bindingSignal]="bindingSignal"
        [selectionMode]="selectionMode()"
        (openGallery)="opened.set({ seq: $event.selectedSeq, index: $event.attachment })"
        (selectionChange)="toggleSelection($event)"
      />
    </div>
    <output class="album-output" aria-live="polite">
      {{ items().length }} items · last opened:
      @if (opened(); as image) {
        seq {{ image.seq }}, index {{ image.index }}
      } @else {
        none
      }
      · selected: {{ selectionSummary() }}
    </output>
    <div class="controls">
      <button (click)="setStatus('pending')">Waiting for download</button>
      <button (click)="progress(25)">Download 25%</button>
      <button (click)="progress(75)">Download 75%</button>
      <button (click)="progress(75, 0)">Stalled download</button>
      <button (click)="setStatus('failed')">Download failure</button>
      <button (click)="setStatus('ready')">Download complete</button>
    </div>
    <p>
      The production overlay consumes explicit states. No network transfer or
      automatic progress timer runs here.
    </p>
    <div class="media-preview" aria-label="Download presentation">
      <app-media-thumbnail [src]="preview" />
      <app-media-download-overlay [state]="state()" [showSpeed]="true" />
    </div>
    <output aria-live="polite"
      >{{ state().status }} · {{ state().loaded }} /
      {{ state().total ?? 'unknown' }} bytes</output
    >
    <div class="controls">
      <button (click)="broken.set(true)">Broken thumbnail</button>
      <button (click)="broken.set(false)">Restore thumbnail</button>
      <button (click)="tall.set(!tall())">Portrait / landscape frame</button>
    </div>
    <div class="media-preview thumbnail-preview" [class.tall]="tall()">
      <app-media-thumbnail [src]="broken() ? invalidImage : preview" />
    </div>
    <p>
      Thumbnail failure is independent of download readiness. Frame resizing
      checks cover/crop behavior, not album layout or scroll compensation.
    </p>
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
    p,
    output {
      line-height: 20px;
    }
    p {
      color: var(--app-text-muted);
    }
    output {
      display: block;
      margin: 12px 0 24px;
    }
    .album-preview {
      border: 1px solid var(--app-border);
      border-radius: 12px;
      padding: 16px 0;
      margin-top: 16px;
    }
    .media-preview {
      position: relative;
      width: 320px;
      max-width: 100%;
      height: 180px;
      border-radius: 12px;
      overflow: hidden;
      margin-top: 16px;
    }
    .tall {
      width: 180px;
      height: 320px;
    }
  `,
})
export class MediaSceneComponent {
  readonly Math = Math;
  readonly count = signal(3);
  readonly portrait = signal(false);
  readonly self = signal(false);
  readonly gallery = signal(false);
  readonly mixed = signal(false);
  readonly tombs = NEVER;
  readonly bindingSignal = new AbortController().signal;
  readonly selectionMode = signal(false);
  readonly selection = signal<ReadonlySet<number>>(new Set());
  readonly opened = signal<{ seq: number; index: number } | null>(null);
  readonly items = computed<GalleryEntry[]>(() => {
    const base = { url: preview, size: 1024 };
    const image = (index: number): GalleryEntry => {
      const portrait = this.portrait() || index % 3 === 1;
      return {
        ...base,
        kind: 'IMAGE',
        name: `Landscape ${index + 1}.svg`,
        mimeType: 'image/svg+xml',
        w: portrait ? 360 : 640,
        h: portrait ? 640 : 360,
      };
    };
    if (!this.mixed()) {
      return Array.from({ length: this.count() }, (_, index) => image(index));
    }
    return [
      image(0),
      {
        ...base,
        kind: 'VIDEO',
        name: 'Clip.mp4',
        mimeType: 'video/mp4',
        w: 640,
        h: 360,
        duration: 12,
      },
      {
        ...base,
        kind: 'AUDIO',
        name: 'Voice.webm',
        mimeType: 'audio/webm',
        duration: 8,
      },
      { ...base, kind: 'FILE', name: 'Notes.pdf', mimeType: 'application/pdf' },
    ];
  });
  readonly entry = computed<MessageEntry | AlbumEntry>(() => {
    const view: EntryView = {
      isSelf: this.self(),
      isShowHead: true,
      hasAvatarColumn: true,
      isGroupStart: true,
      groupPosition: 'single',
    };
    const base = {
      view,
      selections: this.selection,
      renderId: 'media-preview',
    };
    const items = this.items();
    if (this.gallery()) {
      return {
        ...base,
        kind: 'message',
        message: this.source(100, 'GALLERY', { items }),
      };
    }
    const [first, ...rest] = items.map(({ kind, ...content }, index) =>
      this.source(100 + index, kind, content),
    );
    if (!first) throw new Error('Media preview requires at least one item');
    return rest.length
      ? { ...base, kind: 'album', messages: [first, ...rest] }
      : { ...base, kind: 'message', message: first };
  });

  readonly selectionSummary = computed(
    () =>
      Array.from(this.selection(), (seq) => `seq ${seq}`).join('; ') || 'none',
  );

  showImages(count: number) {
    this.resetPreview();
    this.mixed.set(false);
    this.count.set(count);
  }

  resetPreview() {
    this.clearSelection();
    this.opened.set(null);
  }

  toggleSelection(seqs: readonly number[]) {
    this.selectionMode.set(true);
    this.selection.update((value) => toggleSelectedSeqs(value, seqs));
  }

  clearSelection() {
    this.selection.set(new Set());
  }

  private source(
    seq: number,
    contentType: GalleryEntry['kind'] | 'GALLERY',
    content: object,
  ): SourceMessage {
    return parseSourceMessage({
      seq,
      originSeq: seq,
      threadId: 1,
      namespaceId: 0,
      publisherNamespaceId: 0,
      profileNamespaceId: 0,
      profileRev: 0,
      creator: { account: this.self() ? 'you' : 'alex', namespaceId: 0 },
      createdAt: 1735727040000,
      updatedAt: 1735727040000,
      isDeleted: false,
      localState: 'READY',
      contentType,
      content: JSON.stringify(content),
    });
  }

  readonly preview = preview;
  readonly invalidImage = 'data:image/png;base64,AA==';
  readonly broken = signal(false);
  readonly tall = signal(false);
  readonly state = signal<MediaFileProgress>({
    status: 'ready',
    preview: 'original',
    loaded: 1048576,
    total: 1048576,
    bytesPerSecond: null,
  });
  setStatus(status: 'pending' | 'failed' | 'ready') {
    this.state.set({
      ...(status === 'ready' ? { status, preview: 'original' as const } : { status }),
      loaded: status === 'ready' ? 1048576 : 0,
      total: status === 'pending' ? null : 1048576,
      bytesPerSecond: null,
    });
  }
  progress(percent: number, bytesPerSecond = 262144) {
    this.state.set({
      status: 'downloading',
      loaded: (1048576 * percent) / 100,
      total: 1048576,
      bytesPerSecond,
    });
  }
}
