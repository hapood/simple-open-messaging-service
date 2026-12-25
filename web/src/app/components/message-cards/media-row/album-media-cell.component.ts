import { injectPlatform } from '../../../services/platform-bridge';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  ElementRef,
  afterRenderEffect,
} from '@angular/core';
import { FileIconComponent } from '../file-icon.component';
import type { GalleryEntry } from '../media-content';
import {
  MediaFileProgressService,
  type MediaFileProgress,
} from '../../../services/media-file-progress.service';
import { formatDuration } from '../file-meta.util';
import { mediaPreviewUrl } from '../../../services/media-url';
import { AudioPlayerComponent } from '../audio-player/audio-player.component';
import { MediaDownloadOverlayComponent } from './media-download-overlay.component';
import { MediaThumbnailComponent } from './media-thumbnail.component';
import { DestroyRef } from '@angular/core';

const PENDING: MediaFileProgress = {
  status: 'pending',
  loaded: 0,
  total: null,
  bytesPerSecond: null,
};

/** One resource subscription, a type-specific content surface, and a separate download overlay. */
@Component({
  selector: 'app-album-media-cell',
  imports: [
    FileIconComponent,
    AudioPlayerComponent,
    MediaDownloadOverlayComponent,
    MediaThumbnailComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let resource = media();
    <div class="kind" aria-hidden="true">
      @switch (resource.kind) {
        @case ('FILE') {
          <app-file-icon [media]="resource" />
        }
        @case ('IMAGE') {
          <svg
            class="kind-svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <circle cx="8.5" cy="9" r="1.5" />
            <path d="m21 15-4.5-4.5L6 20" />
          </svg>
        }
        @case ('VIDEO') {
          <svg
            class="kind-svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path d="m10 9 5 3-5 3V9z" fill="currentColor" stroke="none" />
          </svg>
        }
        @case ('AUDIO') {
          <svg
            class="kind-svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        }
      }
    </div>
    @if (state().status === 'ready') {
      @switch (resource.kind) {
        @case ('IMAGE') {
          <app-media-thumbnail [src]="thumbnailUrl()" />
        }
        @case ('VIDEO') {
          <app-media-thumbnail [src]="thumbnailUrl()" />
          @if (showVideoControls()) {
            <span class="play" aria-hidden="true">
              <svg
                class="play-svg"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M7.5 5.2v13.6L19 12z" />
              </svg>
            </span>
            <span class="duration">{{
              formatDuration(resource.duration)
            }}</span>
          }
        }
        @case ('AUDIO') {
          @if (audioPlayback()) {
            <app-audio-player
              [messageSeq]="messageSeq()"
              [src]="resource.url"
              [duration]="resource.duration"
              [time]="time()"
              [showUnplayed]="showUnplayed()"
            />
          }
        }
      }
    }
    <app-media-download-overlay [state]="state()" [showSpeed]="showSpeed()" />
    <ng-content />
  `,
  styles: `
    :host {
      display: block;
      position: absolute;
      inset: 0;
      overflow: hidden;
      background: var(--app-surface-elevated, #eee);
      color: var(--app-text-muted, #777);
    }
    :host(.positioned) {
      right: auto;
      bottom: auto;
    }
    :host(.msg-media-cell--audio) {
      --media-ring-size: 28px;
    }
    :host(.compact) {
      --media-ring-size: 24px;
    }
    .kind {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
    }
    .kind-svg {
      display: block;
      width: 24px;
      height: 24px;
    }
    :host(.msg-media-cell--audio) .kind-svg {
      width: 20px;
      height: 20px;
      opacity: 0.52;
    }
    :host(.compact) .kind .kind-svg {
      width: 16px;
      height: 16px;
    }
    app-audio-player {
      position: absolute;
      inset: 0;
    }
    .play {
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      box-sizing: border-box;
      border: 1px solid rgba(255, 255, 255, 0.24);
      border-radius: 50%;
      background: rgba(15, 18, 24, 0.56);
      backdrop-filter: blur(6px);
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.26);
      color: white;
      pointer-events: none;
    }
    .play-svg {
      display: block;
      width: 20px;
      height: 20px;
      margin-left: 2px;
    }
    .duration {
      position: absolute;
      bottom: 6px;
      left: 6px;
      padding: 2px 7px;
      line-height: 14px;
      font-size: 11px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      border-radius: 999px;
      background: rgba(15, 18, 24, 0.58);
      backdrop-filter: blur(4px);
      color: white;
      pointer-events: none;
    }
  `,
  host: {
    '[class]': '"msg-media-cell msg-media-cell--" + media().kind.toLowerCase()',
    '[class.compact]': 'compact()',
    '[class.positioned]': '!!rect()',
    '[attr.data-media-message-id]': 'messageSeq()',
    '[style.left.%]': 'rect()?.xPct',
    '[style.width.%]': 'rect()?.wPct',
  },
})
export class AlbumMediaCellComponent {
  private readonly platform = injectPlatform();
  private readonly files = inject(MediaFileProgressService);
  readonly media = input.required<GalleryEntry>();
  readonly messageSeq = input.required<number>();
  readonly rect = input<{
    xPct: number;
    yPx: number;
    wPct: number;
    hPx: number;
  }>();
  readonly compact = input(false);
  readonly showSpeed = input(false);
  readonly audioPlayback = input(false);
  readonly showVideoControls = input(false);
  readonly time = input('');
  readonly showUnplayed = input(true);
  readonly state = signal<MediaFileProgress>(PENDING);
  readonly thumbnailUrl = computed(() => {
    return mediaPreviewUrl(this.platform.mediaUrl, this.media().url, this.state());
  });
  readonly formatDuration = formatDuration;

  constructor() {
    const host = inject(ElementRef<HTMLElement>).nativeElement;
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    let frame: number | undefined;
    let current: { top: number; height: number } | undefined;
    let target: { top: number; height: number } | undefined;
    const cancel = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    };
    const paint = (value: { top: number; height: number }) => {
      current = value;
      host.style.top = `${value.top}px`;
      host.style.height = `${value.height}px`;
    };
    const settle = () => {
      cancel();
      if (target) paint(target);
    };
    preference.addEventListener('change', settle);
    // The parent commits final album allocation before paint. Only internal cell
    // coordinates interpolate; vertical CSS lengths must be integers every frame.
    const geometry = afterRenderEffect(() => {
      const rect = this.rect();
      cancel();
      if (!rect) {
        current = target = undefined;
        host.style.removeProperty('top');
        host.style.removeProperty('height');
        return;
      }
      target = { top: Math.round(rect.yPx), height: Math.round(rect.hPx) };
      if (!current || preference.matches) {
        paint(target);
        return;
      }
      const from = current;
      const to = target;
      if (from.top === to.top && from.height === to.height) return;
      const start = performance.now();
      const tick = (now: number) => {
        const progress = Math.min(1, Math.max(0, (now - start) / 180));
        const eased = 1 - (1 - progress) ** 3;
        paint({
          top: Math.round(from.top + (to.top - from.top) * eased),
          height: Math.round(from.height + (to.height - from.height) * eased),
        });
        if (progress < 1) frame = requestAnimationFrame(tick);
        else frame = undefined;
      };
      frame = requestAnimationFrame(tick);
    });
    inject(DestroyRef).onDestroy(() => {
      geometry.destroy();
      cancel();
      for (const animation of host.getAnimations()) animation.cancel();
      preference.removeEventListener('change', settle);
    });
    effect((onCleanup) => {
      const media = this.media();
      this.state.set(PENDING);
      const subscription = this.files.observe(media).subscribe({
        next: (state) => this.state.set(state),
        error: () =>
          this.state.set({
            status: 'failed',
            loaded: 0,
            total: null,
            bytesPerSecond: null,
          }),
      });
      onCleanup(() => subscription.unsubscribe());
    });
  }
}
