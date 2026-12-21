import { injectPlatform } from '../../services/platform-bridge';
import type { LocalVideoStream } from '../../services/platform-bridge';
import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import type Artplayer from 'artplayer';
import PhotoSwipe, { type SlideData } from 'photoswipe';
import { MEDIA_STATUS, type AlbumMedia } from '../message-cards/chat-item';
import { firstValueFrom } from 'rxjs';
import { MsgService } from '../../services/message.service';
import { mediaSource } from '../message-cards/media-source';
import { FileIconComponent } from '../message-cards/file-icon.component';
import { ClientStorage } from '../../services/client-storage';
import {
  MediaFileProgressService,
  type MediaFileProgress,
} from '../../services/media-file-progress.service';
import { MediaDownloadOverlayComponent } from '../message-cards/media-row/media-download-overlay.component';
import { ThumbnailProgressComponent } from '../message-cards/media-row/thumbnail-progress.component';
import { MatIconModule } from '@angular/material/icon';
import { DownloadService } from '../../services/download.service';
import { ToastService } from '../../services/toast.service';
import { ImageDownloadService } from '../../services/image-download.service';
import { formatBytes } from '../message-cards/file-meta.util';
import { ANDROID_MEDIA3_ENABLED, NativeVideoService } from '../../services/native-video.service';
import { AlbumMediaCellComponent } from '../message-cards/media-row/album-media-cell.component';
import { AttachmentMetadataComponent } from './attachment-metadata.component';
import { AudioPlayerComponent } from '../message-cards/audio-player/audio-player.component';


/** Business metadata kept alongside PhotoSwipe's image data. */
interface GallerySlideData extends SlideData {
  galleryIndex: number;
  kind: AlbumMedia['kind'];
}

type VideoPlaybackError = 'network' | 'unsupported';

/**
 * Fullscreen gallery powered by PhotoSwipe's gesture engine. Angular owns the chat-specific state
 * (media localization, retry and translated status surfaces); PhotoSwipe owns paging, pinch zoom,
 * double-tap zoom, pan bounds, momentum and vertical-drag dismissal.
 */
@Component({
  selector: 'app-gallery-viewer',
  standalone: true,
  imports: [
    TranslocoPipe,
    MatProgressSpinnerModule,
    AlbumMediaCellComponent,
    MediaDownloadOverlayComponent,
    ThumbnailProgressComponent,
    MatIconModule,
    AttachmentMetadataComponent,
    FileIconComponent,
    AudioPlayerComponent,
  ],
  templateUrl: './gallery-viewer.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './gallery-viewer.component.scss',
})
export class GalleryViewerComponent implements AfterViewInit, OnDestroy {
  private readonly platform = injectPlatform();
  readonly images = input.required<AlbumMedia[]>();
  readonly startIndex = input<number>(0);
  readonly threadId = input<number>(0);
  readonly close = output<void>();
  readonly openDownloads = output<void>();

  @ViewChild('mount', { static: true })
  private readonly mount?: ElementRef<HTMLElement>;
  @ViewChild('thumbRail')
  private readonly thumbRail?: ElementRef<HTMLElement>;

  readonly MEDIA_STATUS = MEDIA_STATUS;
  readonly index = signal(0);
  readonly slideStatuses = signal<ReadonlyMap<number, MediaFileProgress>>(
    new Map(),
  );
  readonly serverProgress = computed(() =>
    this.slideStatuses().get(this.index()),
  );
  private readonly observationRevision = signal(0);
  readonly currentKindIcon = computed(() => {
    switch (this.current()?.kind) {
      case 'image':
        return 'image';
      case 'video':
        return 'movie';
      case 'audio':
        return 'audiotrack';
      default:
        return 'description';
    }
  });
  readonly loadErrors = signal<Set<number>>(new Set());
  readonly videoErrors = signal<Map<number, VideoPlaybackError>>(new Map());
  readonly chromeVisible = signal(true);
  readonly videoFullscreen = signal(false);
  readonly videoPlaying = signal(false);
  readonly current = computed(() => this.images()[this.index()] ?? null);
  readonly currentIsVideo = computed(() => this.current()?.kind === 'video');
  readonly showThumbs = computed(
    () =>
      this.images().length > 1 &&
      (!this.currentIsVideo() || !this.videoPlaying()),
  );
  readonly currentStatus = computed(() => this.serverProgress()?.status);
  readonly currentLoadFailed = computed(() =>
    this.loadErrors().has(this.index()),
  );
  readonly currentUrl = computed(() => {
    const media = this.current();
    return media ? this.downloads.displayUrl(media) : '';
  });
  readonly currentOriginalPreviewTask = computed(() => {
    this.downloads.tasks();
    const media = this.current();
    return media ? this.downloads.task(media) : undefined;
  });
  private readonly webLoadingOriginals = signal<ReadonlySet<string>>(new Set());
  readonly currentOriginalLoading = computed(() => {
    const media = this.current();
    if (!media || media.kind !== 'image') return false;
    if (this.currentOriginalPreviewTask()?.status === 'downloading')
      return true;
    return this.webLoadingOriginals().has(this.downloads.key(media));
  });
  readonly currentOriginalPercent = computed(() => {
    const task = this.currentOriginalPreviewTask();
    if (task?.status !== 'downloading') return null;
    return task.total > 0
      ? Math.min(100, Math.round((task.loaded / task.total) * 100))
      : null;
  });
  readonly currentOriginalDetail = computed(() => {
    const task = this.currentOriginalPreviewTask();
    if (task?.status === 'downloading') {
      if (task.total > 0) {
        const pct = Math.min(100, Math.round((task.loaded / task.total) * 100));
        return `${pct}% · ${formatBytes(task.loaded)} / ${formatBytes(task.total)}`;
      }
      if (task.loaded > 0) {
        return this.i18n.translate('gallery.downloadedBytes', {
          size: formatBytes(task.loaded),
        });
      }
      return '';
    }
    const media = this.current();
    return media && media.size > 0 ? formatBytes(media.size) : '';
  });
  readonly currentNeedsLoad = computed(() => {
    const media = this.current();
    return Boolean(
      this.currentStatus() === MEDIA_STATUS.READY &&
        media?.kind === 'image' &&
        !this.currentOriginalLoading() &&
        this.shouldGate(media),
    );
  });
  readonly saving = signal(false);

  private readonly retryKeys = new Map<number, number>();
  private readonly slides: GallerySlideData[] = [];
  private readonly videoPlayers = new Map<number, Artplayer>();
  private readonly videoPlayerMounts = new Set<number>();
  private readonly videoErrorLayers = new Map<number, HTMLElement>();
  private pswp: PhotoSwipe | null = null;
  private destroying = false;
  private localizationAttempt = 0;
  private readonly renderedBlobUrls = new Map<number, string>();

  private readonly messageApi = inject(MsgService);
  private readonly fileProgress = inject(MediaFileProgressService);
  private readonly database = inject(ClientStorage);
  private readonly i18n = inject(TranslocoService);
  private readonly downloadService = inject(DownloadService);
  private readonly toast = inject(ToastService);
  readonly downloads = inject(ImageDownloadService);
  private readonly nativeVideo = inject(NativeVideoService);
  readonly isAndroidApp = this.platform.kind === 'android';
  readonly useNativeVideo = this.isAndroidApp && ANDROID_MEDIA3_ENABLED;
  readonly compactVideoControls =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(pointer: coarse)').matches ||
      window.innerWidth <= 768);
  private readonly cachedOriginals = signal<ReadonlySet<string>>(new Set());
  private readonly requestedOriginals = signal<ReadonlySet<string>>(new Set());
  private readonly ownedDownloads = new Set<string>();
  readonly formatBytes = formatBytes;

  constructor() {
    effect((onCleanup) => {
      const images = this.images();
      this.observationRevision();
      const subs = images.map((media, slideIndex) =>
        this.fileProgress.observe(media).subscribe({
          next: (state) => {
            const prev = untracked(() => this.slideStatuses().get(slideIndex));
            this.setSlideStatus(slideIndex, state);
            if (state.status === 'ready' && prev?.status !== 'ready') {
              untracked(() => this.refreshReadySlide(slideIndex));
            }
          },
          error: () =>
            this.setSlideStatus(slideIndex, {
              status: 'failed',
              loaded: 0,
              total: null,
              bytesPerSecond: null,
            }),
        }),
      );
      onCleanup(() => subs.forEach((sub) => sub.unsubscribe()));
    });
    effect((onCleanup) => {
      const media = this.current();
      if (!media) return;
      // Timeline deletion coordinates are independent of download authorization.
      const threadId = this.threadId();
      const deletion = this.database.tombstoneCommitted$.subscribe((event) => {
        if (event.threadId !== threadId) return;
        if (event.deletions.some((item) => item.seq === media.msgId))
          this.close.emit();
      });
      onCleanup(() => deletion.unsubscribe());
    });
    effect(() => {
      this.downloads.tasks();
      queueMicrotask(() => this.refreshDownloadedSlides());
    });
  }

  ngAfterViewInit(): void {
    const images = this.images();
    const mount = this.mount?.nativeElement;
    if (!mount || images.length === 0) {
      this.close.emit();
      return;
    }

    this.slides.push(
      ...images.map((image, galleryIndex) => this.toSlide(image, galleryIndex)),
    );
    const initialIndex = Math.max(
      0,
      Math.min(this.startIndex(), images.length - 1),
    );
    this.index.set(initialIndex);

    const pswp = new PhotoSwipe({
      dataSource: this.slides,
      index: initialIndex,
      appendToEl: mount,
      mainClass: 'soms-gallery-pswp',
      bgOpacity: 1,
      loop: images.length > 2,
      preload: [1, 1],
      allowPanToNext: true,
      // A normal pinch should zoom the photo. Avoid an accidental close when the
      // user momentarily pinches below the fitted size.
      pinchToClose: false,
      closeOnVerticalDrag: true,
      wheelToZoom: true,
      imageClickAction: false,
      bgClickAction: 'close',
      // Artplayer owns taps while a video is active; non-visual file and audio slides keep viewer
      // chrome permanently visible so the close and download actions do not vanish on tap.
      tapAction: () => {
        if (this.current()?.kind === 'image') this.toggleChrome();
      },
      doubleTapAction: 'zoom',
      showHideAnimationType: 'none',
      showAnimationDuration: 0,
      hideAnimationDuration: 0,
      zoomAnimationDuration: 280,
      maxZoomLevel: 5,
      secondaryZoomLevel: 2.5,
      closeTitle: this.i18n.translate('gallery.closeAria'),
      arrowPrevTitle: this.i18n.translate('gallery.prevAria'),
      arrowNextTitle: this.i18n.translate('gallery.nextAria'),
      errorMsg: this.i18n.translate('gallery.failed'),
    });

    pswp.on('change', () => {
      this.index.set(pswp.currIndex);
      this.chromeVisible.set(true);
      this.activateVideo(pswp.currIndex);
      queueMicrotask(() => this.scrollCurrentThumbIntoView());
    });
    pswp.on('loadComplete', ({ content, isError }) => {
      const media = this.images()[content.index];
      if (media) this.clearWebLoadingOriginal(media);
      this.setLoadError(content.index, Boolean(isError));
    });
    pswp.on('loadError', ({ content }) => {
      const media = this.images()[content.index];
      if (media) this.clearWebLoadingOriginal(media);
      this.setLoadError(content.index, true);
    });
    pswp.on('contentAppend', ({ content }) => {
      const slide = content.data as GallerySlideData;
      if (slide.kind !== 'video' || !this.isSlideReady(slide.galleryIndex))
        return;
      // PhotoSwipe appends adjacent slides for preload. Only Android's lightweight poster needs setup
      // offscreen; a browser Artplayer is created exclusively for the active slide.
      if (!this.isAndroidApp && slide.galleryIndex !== pswp.currIndex) return;
      void this.mountVideoPlayer(content.element, slide.galleryIndex);
    });
    pswp.on('contentDestroy', ({ content }) => {
      const slide = content.data as GallerySlideData;
      if (slide.kind === 'video') this.destroyVideoPlayer(slide.galleryIndex);
    });
    pswp.on('destroy', () => {
      this.pswp = null;
      if (!this.destroying) this.close.emit();
    });

    this.pswp = pswp;
    pswp.init();
    this.activateVideo(initialIndex);
    const mediaCache = this.platform.mediaCache;
    if (mediaCache.supported) {
      for (const media of images.filter((item) => item.kind === 'image')) {
        void mediaCache.hasCached(media.src)
          .then((cached) => {
            if (!cached || this.destroying) return;
            this.cachedOriginals.update(
              (current) => new Set([...current, this.downloads.key(media)]),
            );
            const i = images.indexOf(media);
            if (!this.isSlideReady(i)) return;
            delete this.slides[i].html;
            this.slides[i].src = this.platform.mediaUrl.assetUrl(media.src);
            this.slides[i].msrc = this.downloads.thumbnailUrl(media);
            this.pswp?.refreshSlideContent(i);
          })
          .catch(() => undefined);
      }
    }
  }

  ngOnDestroy(): void {
    this.destroying = true;
    for (const media of this.images()) {
      const key = this.downloads.key(media);
      const task = this.downloads.task(media);
      if (this.ownedDownloads.has(key) && task?.status === 'downloading')
        this.downloads.cancel(media);
    }
    this.destroyVideoPlayers();
    this.pswp?.destroy();
    this.pswp = null;
  }

  goTo(index: number): void {
    const images = this.images();
    if (index < 0 || index >= images.length) return;
    if (this.pswp) {
      this.pswp.goTo(index);
    } else {
      this.index.set(index);
      this.chromeVisible.set(true);
    }
  }

  dismiss(event: MouseEvent): void {
    event.stopPropagation();
    this.pswp?.close();
  }

  toggleChrome(): void {
    this.chromeVisible.update((visible) => !visible);
  }

  async saveCurrent(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    const media = this.current();
    if (!media || this.saving()) return;
    await this.saveMedia(media);
  }

  loadCurrent(): void {
    const media = this.current();
    if (!media || media.kind !== 'image') return;
    if (this.platform.kind === 'browser') {
      const key = this.downloads.key(media);
      this.requestedOriginals.update((current) => new Set([...current, key]));
      const i = this.index();
      if (this.slides[i]) {
        if (this.pswp) {
          this.webLoadingOriginals.update(
            (current) => new Set([...current, key]),
          );
        }
        delete this.slides[i].html;
        this.slides[i].src = this.platform.mediaUrl.assetUrl(media.src);
        this.slides[i].msrc = this.downloads.thumbnailUrl(media);
        this.pswp?.refreshSlideContent(i);
      }
      return;
    }
    const task = this.downloads.task(media);
    if (!task || task.status === 'failed')
      this.ownedDownloads.add(this.downloads.key(media));
    this.downloads.start(media, this.threadId());
  }

  cancelCurrentDownload(event: MouseEvent): void {
    event.stopPropagation();
    const media = this.current();
    if (!media) return;
    this.ownedDownloads.delete(this.downloads.key(media));
    this.downloads.cancel(media);
  }

  retryCurrentDownload(): void {
    const media = this.current();
    if (media) {
      this.ownedDownloads.add(this.downloads.key(media));
      this.downloads.retry(media, this.threadId());
    }
  }

  /** Retry a transient image fetch with a cache-busted URL. */
  retryLoad(): void {
    const i = this.index();
    const image = this.images()[i];
    if (!image) return;
    this.retryKeys.set(i, (this.retryKeys.get(i) ?? 0) + 1);
    delete this.slides[i].html;
    this.slides[i].src = this.imageUrl(image, i);
    this.slides[i].msrc = this.downloads.thumbnailUrl(image);
    if (this.platform.kind === 'browser' && !this.shouldGate(image) && this.pswp) {
      this.webLoadingOriginals.update(
        (current) => new Set([...current, this.downloads.key(image)]),
      );
    }
    this.setLoadError(i, false);
    this.pswp?.refreshSlideContent(i);
  }

  retryVideo(): void {
    this.retryVideoAt(this.index());
  }

  private retryVideoAt(i: number): void {
    const media = this.images()[i];
    if (!media || media.kind !== 'video') return;
    this.retryKeys.set(i, (this.retryKeys.get(i) ?? 0) + 1);
    this.destroyVideoPlayer(i);
    this.slides[i].html = this.videoSlideHtml(i);
    this.setVideoError(i, null);
    this.pswp?.refreshSlideContent(i);
  }

  /** Retry backend localization for a federated media item. */
  async relocalizeCurrent(): Promise<void> {
    const image = this.current();
    if (!image) return;

    const i = this.index();
    const attempt = ++this.localizationAttempt;
    const isCurrent = () =>
      !this.destroying &&
      this.localizationAttempt === attempt &&
      this.current() === image;
    this.setLoadError(i, false);

    try {
      const source = mediaSource(image.src);
      if (source.kind === 'unmanaged') return;
      const response = await firstValueFrom(
        this.messageApi.relocalizeMedia(source.threadId, source.seq),
      );
      if (!isCurrent()) return;
      if (response.code !== 0 || !response.data) {
        throw new Error('media retry was rejected');
      }
      if (response.data.status === MEDIA_STATUS.FAILED) {
        this.setLoadError(i, true);
      } else {
        this.observationRevision.update((revision) => revision + 1);
      }
    } catch {
      if (isCurrent()) this.setLoadError(i, true);
    }
  }

  private toSlide(image: AlbumMedia, galleryIndex: number): GallerySlideData {
    if (image.kind === 'file' || image.kind === 'audio') {
      return {
        html: '<div class="gv-unloaded-slide"></div>',
        width: 280,
        height: 220,
        galleryIndex,
        kind: image.kind,
      };
    }
    if (!this.isSlideReady(galleryIndex)) {
      return {
        html: '<div class="gv-unloaded-slide"></div>',
        width: image.w,
        height: image.h,
        galleryIndex,
        kind: image.kind,
      };
    }
    if (image.kind === 'video') {
      return {
        html: this.videoSlideHtml(galleryIndex),
        width: image.w,
        height: image.h,
        galleryIndex,
        kind: image.kind,
      };
    }
    return {
      src: this.imageUrl(image, galleryIndex),
      msrc: this.downloads.thumbnailUrl(image),
      width: image.w,
      height: image.h,
      alt: '',
      galleryIndex,
      kind: image.kind,
    };
  }

  private setSlideStatus(index: number, state: MediaFileProgress): void {
    this.slideStatuses.update((current) => {
      const next = new Map(current);
      next.set(index, state);
      return next;
    });
  }

  private isSlideReady(index: number): boolean {
    return this.slideStatuses().get(index)?.status === MEDIA_STATUS.READY;
  }

  private clearWebLoadingOriginal(media: AlbumMedia): void {
    const key = this.downloads.key(media);
    if (!this.webLoadingOriginals().has(key)) return;
    this.webLoadingOriginals.update((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }

  private imageUrl(image: AlbumMedia, index: number): string {
    const base = this.shouldGate(image)
      ? this.downloads.thumbnailUrl(image)
      : (this.platform.kind !== 'browser')
        ? this.downloads.displayUrl(image)
        : this.platform.mediaUrl.assetUrl(image.src);
    const retryKey = this.retryKeys.get(index) ?? 0;
    if (retryKey === 0 || /^(blob:|data:)/.test(base)) return base;
    return `${base}${base.includes('?') ? '&' : '?'}_r=${retryKey}`;
  }

  private shouldGate(media: AlbumMedia): boolean {
    if (/^(blob:|data:)/.test(media.src)) return false;
    return (this.platform.kind !== 'browser')
      ? !this.downloads.isLoaded(media) &&
          !this.cachedOriginals().has(this.downloads.key(media))
      : !this.requestedOriginals().has(this.downloads.key(media));
  }

  private refreshDownloadedSlides(): void {
    if (!this.pswp || this.platform.kind === 'browser') return;
    this.images().forEach((media, i) => {
      if (
        media.kind !== 'image' ||
        !this.isSlideReady(i) ||
        !this.downloads.isLoaded(media)
      )
        return;
      const url = this.downloads.displayUrl(media);
      if (this.renderedBlobUrls.get(i) === url) return;
      this.renderedBlobUrls.set(i, url);
      const slide = this.slides[i];
      delete slide.html;
      slide.src = url;
      slide.msrc = this.downloads.thumbnailUrl(media);
      this.pswp?.refreshSlideContent(i);
    });
  }

  private refreshReadySlide(index: number): void {
    const media = this.images()[index];
    const slide = this.slides[index];
    if (!media || !slide) return;
    this.setLoadError(index, false);
    this.setVideoError(index, null);
    if (media.kind === 'image') {
      delete slide.html;
      slide.src = this.imageUrl(media, index);
      slide.msrc = this.downloads.thumbnailUrl(media);
    } else if (media.kind === 'video') {
      delete slide.src;
      delete slide.msrc;
      slide.html = this.videoSlideHtml(index);
    }
    this.pswp?.refreshSlideContent(index);
    if (media.kind === 'video' && index === this.index()) {
      this.activateVideo(index);
    }
  }

  private setLoadError(index: number, failed: boolean): void {
    this.loadErrors.update((current) => {
      const next = new Set(current);
      if (failed) next.add(index);
      else next.delete(index);
      return next;
    });
  }

  private setVideoError(index: number, error: VideoPlaybackError | null): void {
    this.videoErrors.update((current) => {
      const next = new Map(current);
      if (error) next.set(index, error);
      else next.delete(index);
      return next;
    });

    const layer = this.videoErrorLayers.get(index);
    if (!layer) return;
    layer.hidden = error === null;
    if (!error) return;

    const message = layer.querySelector<HTMLElement>(
      '.gv-video-error__message',
    );
    const action = layer.querySelector<HTMLButtonElement>(
      '.gv-video-error__action',
    );
    if (message) {
      message.textContent = this.i18n.translate(
        error === 'network'
          ? 'gallery.videoNetworkFailed'
          : 'gallery.videoUnsupported',
      );
    }
    if (action) {
      action.textContent = this.i18n.translate(
        error === 'network' ? 'common.retry' : 'gallery.downloadVideo',
      );
    }
  }

  private videoSlideHtml(index: number): string {
    if (this.isAndroidApp) {
      const media = this.images()[index];
      if (media?.kind !== 'video')
        throw new Error('Video slide requires video metadata');
      const width = media.w;
      const height = media.h;
      const thumbnail = this.nativeVideo.thumbnailUrl(media.src);
      return `<div class="gv-native-video-shell" style="--gv-video-ratio:${width}/${height}">
        <div class="gv-slide-video gv-native-video-poster" data-gallery-index="${index}">
          ${thumbnail ? `<img class="gv-native-video-thumbnail" src="${thumbnail}" alt="">` : ''}
          <button type="button" class="gv-native-video-open" aria-label="${this.i18n.translate('gallery.openVideoAria')}">
            <span aria-hidden="true"></span>
          </button>
        </div>
      </div>`;
    }
    return `<div class="gv-slide-video" data-gallery-index="${index}"></div>`;
  }

  private async mountVideoPlayer(
    contentElement: HTMLElement | undefined,
    index: number,
  ): Promise<void> {
    const container = contentElement?.matches('.gv-slide-video')
      ? (contentElement as HTMLDivElement)
      : contentElement?.querySelector<HTMLDivElement>('.gv-slide-video');
    const media = this.images()[index];
    if (!container || media?.kind !== 'video') return;

    if (this.videoPlayers.has(index) || this.videoPlayerMounts.has(index))
      return;
    this.videoPlayerMounts.add(index);
    try {
      if (this.isAndroidApp) {
        if (index !== this.index()) return;
        if (this.useNativeVideo) {
          await this.nativeVideo.open(media.src);
          return;
        }
        const stream = await this.nativeVideo.stream(media.src);
        if (!container.isConnected || index !== this.index()) return;
        if (!stream) {
          this.setVideoError(index, 'network');
          return;
        }
        container.replaceChildren();
        await this.createVideoPlayer(container, media, index, stream);
        return;
      }
      await this.createVideoPlayer(container, media, index, null);
    } catch {
      this.setVideoError(index, 'network');
    } finally {
      this.videoPlayerMounts.delete(index);
    }
  }

  private async createVideoPlayer(
    container: HTMLDivElement,
    media: AlbumMedia,
    index: number,
    localStream: LocalVideoStream | null,
  ): Promise<void> {
    const { default: ArtplayerPlayer } = await import('artplayer');
    if (!container.isConnected || index !== this.index()) return;
    const setVideoGestureIsolation =
      this.prepareVideoGestureIsolation(container);

    const player = new ArtplayerPlayer({
      container,
      url: localStream?.streamUrl ?? this.imageUrl(media, index),
      // Old Android WebView otherwise injects an `android-webview-video-poster:` resource. Once the
      // video is CORS-enabled for canvas capture that private scheme fails CORS and emits a spurious
      // media error before the real localhost stream starts. An explicit inert poster avoids the probe.
      moreVideoAttr: localStream
        ? {
            crossOrigin: 'anonymous',
            poster:
              'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
          }
        : {},
      autoplay: index === this.index(),
      muted: false,
      playsInline: true,
      gesture: true,
      fastForward: true,
      lock: true,
      setting: true,
      playbackRate: true,
      pip:
        !this.compactVideoControls &&
        typeof document !== 'undefined' &&
        document.pictureInPictureEnabled === true,
      fullscreen: true,
      fullscreenWeb: !this.compactVideoControls,
      autoOrientation: true,
      mutex: true,
      backdrop: false,
      theme: '#5b8cff',
      lang: this.i18n.getActiveLang().toLowerCase().startsWith('zh')
        ? 'zh-cn'
        : 'en',
    });
    player.on('control', (visible: boolean) => {
      if (index === this.index() && !this.videoFullscreen()) {
        this.chromeVisible.set(visible);
      }
    });
    player.on('video:pause', () => {
      if (index === this.index() && !this.videoFullscreen()) {
        this.videoPlaying.set(false);
        this.chromeVisible.set(true);
      }
    });
    player.on('video:ended', () => {
      if (index === this.index()) this.videoPlaying.set(false);
    });
    const syncFullscreen = (active: boolean) => {
      if (index !== this.index()) return;
      setVideoGestureIsolation(active);
      this.videoFullscreen.set(active);
      this.chromeVisible.set(!active);
    };
    player.on('fullscreen', syncFullscreen);
    player.on('fullscreenWeb', syncFullscreen);
    this.videoPlayers.set(index, player);
    const errorLayer = this.createVideoErrorLayer(index);
    container.append(errorLayer);
    this.videoErrorLayers.set(index, errorLayer);

    const onPlayable = () => {
      this.setVideoError(index, null);
      if (index === this.index()) this.videoPlaying.set(true);
    };
    player.on('video:loadedmetadata', () => {
      const { videoWidth: width, videoHeight: height } = player.video;
      if (width < 1 || height < 1) return;
      // Old messages may contain encoded dimensions without the display-matrix rotation applied.
      // Correct the existing slide in place; refreshing content would destroy the active player.
      const data = this.slides[index];
      if (data) {
        data.width = width;
        data.height = height;
      }
      container
        .closest<HTMLElement>('.gv-native-video-shell')
        ?.style.setProperty('--gv-video-ratio', `${width}/${height}`);
      const slide = this.pswp?.currSlide;
      if (slide?.index === index) {
        slide.width = width;
        slide.height = height;
        slide.content.width = width;
        slide.content.height = height;
        slide.resize();
      }
    });
    player.on('video:loadeddata', () => this.setVideoError(index, null));
    player.on('video:playing', onPlayable);
    player.on('video:canplay', () => this.setVideoError(index, null));
    player.on('video:error', () => {
      const code = player.video.error?.code;
      console.warn(
        '[video-playback] media error',
        JSON.stringify({
          code: code ?? null,
          message: player.video.error?.message ?? '',
          readyState: player.video.readyState,
          networkState: player.video.networkState,
        }),
      );
      if (code === MediaError.MEDIA_ERR_ABORTED) return;
      if (code === MediaError.MEDIA_ERR_NETWORK)
        this.setVideoError(index, 'network');
      else if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED)
        this.setVideoError(index, 'unsupported');
    });
    if (index === this.index()) {
      void player.play().catch(() => {
        // Browsers may require one tap for audible autoplay; the play affordance stays visible.
      });
    }
  }

  private activateVideo(activeIndex: number): void {
    this.videoPlaying.set(false);
    for (const index of [...this.videoPlayers.keys()]) {
      if (index !== activeIndex) this.destroyVideoPlayer(index);
    }

    if (!this.isSlideReady(activeIndex)) return;

    const player = this.videoPlayers.get(activeIndex);
    if (player) {
      void player.play().catch(() => {
        // Expected in browser engines that disallow audible autoplay.
      });
      return;
    }

    const media = this.images()[activeIndex];
    const contentElement = this.pswp?.currSlide?.content.element;
    if (media?.kind === 'video' && contentElement) {
      void this.mountVideoPlayer(contentElement, activeIndex);
    }
  }

  private destroyVideoPlayer(index: number): void {
    this.videoErrorLayers.delete(index);
    const player = this.videoPlayers.get(index);
    if (!player) return;
    if (index === this.index()) this.videoFullscreen.set(false);
    this.videoPlayers.delete(index);
    // `true` clears Artplayer's <video> element as well as its UI. This closes the media request and
    // releases decoder/buffer resources; the player is rebuilt on demand if the user returns.
    player.destroy(true);
  }

  /** Normal viewing keeps PhotoSwipe paging available over the video surface. Artplayer takes exclusive
   *  ownership only while it is fullscreen, where an outer-gallery gesture would be surprising. */
  private prepareVideoGestureIsolation(
    container: HTMLElement,
  ): (active: boolean) => void {
    let isolated = false;
    const stop = (event: Event) => {
      if (isolated) event.stopPropagation();
    };
    container.addEventListener('pointerdown', stop);
    container.addEventListener('pointermove', stop);
    container.addEventListener('pointerup', stop);
    container.addEventListener('pointercancel', stop);
    return (active: boolean) => {
      isolated = active;
    };
  }

  private createVideoErrorLayer(index: number): HTMLElement {
    const layer = document.createElement('div');
    layer.className = 'gv-video-error';
    layer.hidden = true;
    layer.setAttribute('role', 'alert');

    const icon = document.createElement('span');
    icon.className = 'gv-video-error__icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '!';

    const message = document.createElement('p');
    message.className = 'gv-video-error__message';

    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'gv-video-error__action';
    action.addEventListener('click', (event) => {
      event.stopPropagation();
      if (this.videoErrors().get(index) === 'network') {
        this.retryVideoAt(index);
      } else {
        void this.saveVideo(index);
      }
    });

    layer.append(icon, message, action);
    return layer;
  }

  private async saveVideo(index: number): Promise<void> {
    const media = this.images()[index];
    if (media?.kind === 'video') await this.saveMedia(media);
  }

  private async saveMedia(media: AlbumMedia): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    let notifiedProgress = false;
    let completed = false;
    const viewDownloads = () => {
      this.pswp?.close();
      this.openDownloads.emit();
    };
    const watchSub = (this.platform.kind !== 'browser')
      ? this.downloadService.watchThread(this.threadId()).subscribe((event) => {
          if (
            event.type === 'upsert' &&
            event.task.request.path === media.src
          ) {
            if (event.task.phase === 'completed') {
              completed = true;
            } else if (
              !notifiedProgress &&
              event.task.phase === 'downloading' &&
              (event.task.loaded > 0 || event.task.total !== null)
            ) {
              notifiedProgress = true;
              this.toast.info(this.i18n.translate('gallery.downloadStarted'), {
                action: this.i18n.translate('gallery.viewDownloads'),
                onAction: viewDownloads,
              });
            }
          }
        })
      : undefined;
    try {
      await this.downloadService.download({
        threadId: this.threadId(),
        path: media.src,
        filename: media.name,
        mimeType: media.mimeType,
      });
      if ((this.platform.kind !== 'browser')) {
        if (completed && !notifiedProgress) {
          this.toast.info(this.i18n.translate('gallery.saved'), {
            action: this.i18n.translate('gallery.viewDownloads'),
            onAction: viewDownloads,
          });
        }
      } else {
        this.toast.info(this.i18n.translate('gallery.downloadStarted'));
      }
    } catch (error) {
      console.error('[gallery] save failed:', error);
      this.toast.warn(this.i18n.translate('gallery.saveFailed'));
    } finally {
      watchSub?.unsubscribe();
      this.saving.set(false);
    }
  }

  private destroyVideoPlayers(): void {
    for (const index of [...this.videoPlayers.keys()]) {
      this.destroyVideoPlayer(index);
    }
  }

  private scrollCurrentThumbIntoView(): void {
    const current = this.thumbRail?.nativeElement.querySelector<HTMLElement>(
      `[data-index="${this.index()}"]`,
    );
    current?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'center',
    });
  }
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
