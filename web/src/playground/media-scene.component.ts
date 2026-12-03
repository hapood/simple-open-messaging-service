import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { MediaRowComponent } from '../app/components/message-cards/media-row/media-row.component';
import type {
  AlbumMedia,
  MediaMessageItem,
  ImageMedia,
} from '../app/components/message-cards/chat-item';
import { message } from './fixtures';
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
      <button (click)="mixed.set(false); count.set(1)">Single image</button>
      <button (click)="mixed.set(false); count.set(3)">
        Three-image album
      </button>
      <button (click)="mixed.set(false); count.set(8)">
        Eight-image album
      </button>
      <button (click)="count.set(Math.min(12, count() + 1))">
        Append album image
      </button>
      <button (click)="portrait.set(!portrait())">
        Change image aspect ratios
      </button>
      <button (click)="self.set(!self())">Self / peer media</button>
      <button (click)="gallery.set(!gallery())">Album / gallery card</button>
      <button (click)="mixed.set(!mixed())">Mixed media album</button>
    </div>
    <p>
      Real MediaRowComponent and layoutAlbum geometry. Local image assets
      require no download-service replacement. Click a cell to inspect its
      navigation output.
    </p>
    <div class="album-preview">
      <app-msg-media-row
        [data]="album()"
        [isShowHead]="true"
        (openImage)="selected.set($event.index)"
      />
    </div>
    <output class="album-output" aria-live="polite"
      >{{ count() }} images · selected cell: {{ selected() ?? 'none' }}</output
    >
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
  readonly selected = signal<number | null>(null);
  readonly album = computed<MediaMessageItem>(() => ({
    ...message(100, this.self()),
    contentType: this.gallery() ? 'GALLERY' : 'IMAGE',
    images: this.mixed() ? this.mixedMedia() : this.imageMedia(),
  }));
  private imageMedia(): ImageMedia[] {
    return Array.from({ length: this.count() }, (_, index) => ({
      kind: 'image',
      src: preview,
      name: `Landscape ${index + 1}.svg`,
      size: 1024,
      mimeType: 'image/svg+xml',
      senderName: 'Alex',
      sentAt: 1735727040000,
      msgId: 100 + index,
      w: this.portrait() || index % 3 === 1 ? 360 : 640,
      h: this.portrait() || index % 3 === 1 ? 640 : 360,
    }));
  }
  private mixedMedia(): AlbumMedia[] {
    const base = {
      src: preview,
      size: 1024,
      senderName: 'Alex',
      sentAt: 1735727040000,
    };
    return [
      {
        ...base,
        kind: 'image',
        name: 'Photo.svg',
        mimeType: 'image/svg+xml',
        msgId: 201,
        w: 640,
        h: 360,
      },
      {
        ...base,
        kind: 'video',
        name: 'Clip.mp4',
        mimeType: 'video/mp4',
        msgId: 202,
        w: 640,
        h: 360,
        duration: 12,
      },
      {
        ...base,
        kind: 'audio',
        name: 'Voice.webm',
        mimeType: 'audio/webm',
        msgId: 203,
        duration: 8,
      },
      {
        ...base,
        kind: 'file',
        name: 'Notes.pdf',
        mimeType: 'application/pdf',
        msgId: 204,
      },
    ];
  }
  readonly preview = preview;
  readonly invalidImage = 'data:image/png;base64,AA==';
  readonly broken = signal(false);
  readonly tall = signal(false);
  readonly state = signal<MediaFileProgress>({
    status: 'ready',
    loaded: 1048576,
    total: 1048576,
    bytesPerSecond: null,
  });
  setStatus(status: 'pending' | 'failed' | 'ready') {
    this.state.set({
      status,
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
