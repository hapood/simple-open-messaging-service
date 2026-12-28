import { injectPlatform } from '../../services/platform-bridge';
import { GalleryControls } from './gallery-controls';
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
import { MEDIA_STATUS, type GallerySlide } from './gallery-media';
import { firstValueFrom } from 'rxjs';
import { MsgService } from '../../services/message.service';
import { mediaSource } from '../message-cards/media-source';
import { FileIconComponent } from '../message-cards/file-icon.component';
import {
  MediaFileProgressService,
  type MediaFileProgress,
} from '../../services/media-file-progress.service';
import { MediaDownloadOverlayComponent } from '../message-cards/media-row/media-download-overlay.component';
import { ThumbnailProgressComponent } from '../message-cards/media-row/thumbnail-progress.component';
import { DownloadService } from '../../services/download.service';
import { ToastService } from '../../services/toast.service';
import { mediaPreviewUrl } from '../../services/media-url';
import { mediaEntryKey } from '../../services/media-cache/media-cache';
import { ImageDownloadService } from '../../services/image-download.service';
import { formatBytes } from '../message-cards/file-meta.util';
import {
  ANDROID_MEDIA3_ENABLED,
  NativeVideoService,
} from '../../services/native-video.service';
import { AlbumMediaCellComponent } from '../message-cards/media-row/album-media-cell.component';
import { AttachmentMetadataComponent } from './attachment-metadata.component';
import { AudioPlayerComponent } from '../message-cards/audio-player/audio-player.component';

/** Business metadata kept alongside PhotoSwipe's image data. */
interface PhotoSwipeSlideData extends SlideData {
  galleryIndex: number;
  kind: GallerySlide['resource']['kind'];
}

type VideoPlaybackError = 'network' | 'unsupported';

/**
 * Fullscreen gallery powered by PhotoSwipe's gesture engine. Angular owns the chat-specific state
 * (media localization, retry and translated status surfaces); PhotoSwipe owns paging, pinch zoom,
 * double-tap zoom, pan bounds, momentum and vertical-drag dismissal.
 */
@Component({
  selector: 'app-gallery-viewer',
  host: {
    '(pointerdown)': 'controls.pointer($event.pointerType)',
    '(pointermove)': 'mouseMove($event)',
    '(document:keydown)': 'shortcut($event)',
    '[class.gv-touch]': 'controls.touch()',
    '[class.gv-info-open]': 'controls.info()',
  },
  standalone: true,
  imports: [
    TranslocoPipe,
    MatProgressSpinnerModule,
    AlbumMediaCellComponent,
    MediaDownloadOverlayComponent,
    ThumbnailProgressComponent,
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
  readonly slides = input.required<readonly GallerySlide[]>();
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
  readonly loadErrors = signal<Set<number>>(new Set());
  readonly videoErrors = signal<Map<number, VideoPlaybackError>>(new Map());
  readonly controls = new GalleryControls();
  readonly browser = this.platform.kind === 'browser';
  readonly chromeVisible = computed(
    () =>
      !this.videoFullscreen() &&
      (this.current()?.resource.kind === 'FILE' ||
        this.current()?.resource.kind === 'AUDIO' ||
        this.controls.keyboard() ||
        this.controls.info() ||
        this.controls.visible()),
  );
  readonly loadOverlayVisible = computed(
    () =>
      !this.videoFullscreen() &&
      (this.controls.info() ||
        this.controls.keyboard() ||
        !this.controls.dismissed()),
  );
  readonly videoFullscreen = signal(false);
  readonly videoPlaying = signal(false);
  readonly current = computed(() => this.slides()[this.index()] ?? null);
  readonly currentIsVideo = computed(
    () => this.current()?.resource.kind === 'VIDEO',
  );
  readonly showThumbs = computed(
    () =>
      this.slides().length > 1 &&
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
    return !this.browser && media ? this.downloads.task(media) : undefined;
  });
  private readonly webLoadingOriginals = signal<ReadonlySet<string>>(new Set());
  readonly currentOriginalLoading = computed(() => {
    const media = this.current();
    if (!media || media.resource.kind !== 'IMAGE') return false;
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
    return media && media.resource.size > 0
      ? formatBytes(media.resource.size)
      : '';
  });
  readonly currentNeedsLoad = computed(() => {
    const media = this.current();
    return Boolean(
      this.currentStatus() === MEDIA_STATUS.READY &&
        media?.resource.kind === 'IMAGE' &&
        !this.currentOriginalLoading() &&
        this.shouldGate(this.index()),
    );
  });
  readonly saving = signal(false);

  private readonly retryKeys = new Map<number, number>();
  private readonly photoSwipeSlides: PhotoSwipeSlideData[] = [];
  private readonly videoPlayers = new Map<number, Artplayer>();
  private readonly videoPlayerMounts = new Set<number>();
  private readonly videoErrorLayers = new Map<number, HTMLElement>();
  private pswp: PhotoSwipe | null = null;
  private destroying = false;
  private localizationAttempt = 0;
  private readonly renderedBlobUrls = new Map<number, string>();

  private readonly messageApi = inject(MsgService);
  private readonly fileProgress = inject(MediaFileProgressService);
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
  private readonly originalCacheChecks = new Set<number>();
  private readonly unsubscribeMediaEntries: () => void;
  readonly formatBytes = formatBytes;

  constructor() {
    // Cache entry events arrive from Rust push, so a completed background download can upgrade a
    // slide immediately without the pager first walking past it (which is all ensureOriginalsCached
    // covers). On browser hosts the stream is empty and this subscription is inert.
    this.unsubscribeMediaEntries = this.platform.mediaCache.subscribe((change) => {
      if (this.destroying) return;
      if (change.kind === 'cleared') {
        this.cachedOriginals.set(new Set());
        return;
      }
      const slides = this.slides();
      for (let i = 0; i < slides.length; i++) {
        const media = slides[i];
        if (media.resource.kind !== 'IMAGE') continue;
        if (mediaEntryKey(media.resource.url) !== change.key) continue;
        if (change.kind === 'downloaded') {
          this.applyOriginalCached(i, media);
        } else {
          // Evicted bytes leave the ready set; an already-painted slide keeps its rendered src.
          const key = this.downloads.key(media);
          this.cachedOriginals.update((current) => {
            const next = new Set(current);
            next.delete(key);
            return next;
          });
        }
      }
    });
    effect((onCleanup) => {
      const slides = this.slides();
      this.observationRevision();
      const subs = slides.map((media, slideIndex) =>
        this.fileProgress.observe(media.resource).subscribe({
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
    effect(() => {
      this.downloads.tasks();
      queueMicrotask(() => this.refreshDownloadedSlides());
    });
  }

  ngAfterViewInit(): void {
    const slides = this.slides();
    const mount = this.mount?.nativeElement;
    if (!mount || slides.length === 0) {
      this.close.emit();
      return;
    }

    // Terminal progress states are immutable per digest, so already-resolved slides can carry a
    // real src on the very first PhotoSwipe paint instead of waiting for a progress round trip.
    const primed = new Map<number, MediaFileProgress>();
    for (const [i, media] of slides.entries()) {
      const state = this.fileProgress.snapshot(media.resource);
      if (state) primed.set(i, state);
    }
    if (primed.size > 0) this.slideStatuses.set(primed);

    this.photoSwipeSlides.push(
      ...slides.map((image, galleryIndex) => this.toSlide(image, galleryIndex)),
    );
    const initialIndex = Math.max(
      0,
      Math.min(this.startIndex(), slides.length - 1),
    );
    this.index.set(initialIndex);

    const pswp = new PhotoSwipe({
      dataSource: this.photoSwipeSlides,
      index: initialIndex,
      appendToEl: mount,
      mainClass: 'soms-gallery-pswp',
      bgOpacity: 1,
      loop: slides.length > 2,
      preload: [1, 1],
      allowPanToNext: true,
      // A normal pinch should zoom the photo. Avoid an accidental close when the
      // user momentarily pinches below the fitted size.
      pinchToClose: false,
      closeOnVerticalDrag: true,
      trapFocus: false,
      escKey: false,
      getViewportSizeFn: () => ({
        x: mount.clientWidth,
        y: mount.clientHeight,
      }),
      wheelToZoom: true,
      imageClickAction: () => this.toggleChrome(),
      bgClickAction: () => this.toggleChrome(),
      // Artplayer owns taps while a video is active; non-visual file and audio slides keep viewer
      // chrome permanently visible so the close and download actions do not vanish on tap.
      tapAction: () => {
        if (this.current()?.resource.kind === 'IMAGE') this.toggleChrome();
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
      this.activateVideo(pswp.currIndex);
      this.ensureOriginalsCached(pswp.currIndex);
      queueMicrotask(() => this.scrollCurrentThumbIntoView());
    });
    pswp.on('loadComplete', ({ content, isError }) => {
      const media = this.slides()[content.index];
      if (media) this.clearWebLoadingOriginal(media);
      this.setLoadError(content.index, Boolean(isError));
    });
    pswp.on('loadError', ({ content }) => {
      const media = this.slides()[content.index];
      if (media) this.clearWebLoadingOriginal(media);
      this.setLoadError(content.index, true);
    });
    pswp.on('contentAppend', ({ content }) => {
      const slide = content.data as PhotoSwipeSlideData;
      if (slide.kind !== 'VIDEO' || !this.isSlideReady(slide.galleryIndex))
        return;
      // Never open streams for PhotoSwipe's adjacent preload slots.
      if (slide.galleryIndex !== pswp.currIndex) return;
      void this.mountVideoPlayer(content.element, slide.galleryIndex);
    });
    pswp.on('contentDestroy', ({ content }) => {
      const slide = content.data as PhotoSwipeSlideData;
      if (slide.kind === 'VIDEO') this.destroyVideoPlayer(slide.galleryIndex);
    });
    pswp.on('destroy', () => {
      this.pswp = null;
      if (!this.destroying) this.close.emit();
    });

    pswp.on('verticalDrag', (event) => {
      if (
        !this.controls.touch() ||
        this.controls.info() ||
        this.current()?.resource.kind !== 'IMAGE'
      )
        event.preventDefault();
    });
    pswp.on('keydown', (event) => {
      if (
        this.controls.info() ||
        mount.closest('[inert]') ||
        event.originalEvent.target instanceof HTMLButtonElement
      )
        event.preventDefault();
    });
    this.pswp = pswp;
    pswp.init();
    mount.tabIndex = -1;
    mount.focus({ preventScroll: true });
    this.controls.reveal();
    this.activateVideo(initialIndex);
    this.ensureOriginalsCached(initialIndex);
  }

  /** Check the native original cache only for slides the pager can actually reach next, instead of
   *  hashing through every file in a large gallery before the first image is even visible. */
  private ensureOriginalsCached(center: number): void {
    if (this.browser || !this.platform.mediaCache.supported) return;
    const slides = this.slides();
    for (const i of [center - 1, center, center + 1]) {
      if (i < 0 || i >= slides.length || this.originalCacheChecks.has(i)) continue;
      const media = slides[i];
      if (media.resource.kind !== 'IMAGE') continue;
      this.originalCacheChecks.add(i);
      void this.platform.mediaCache
        .hasCached(media.resource.url)
        .then((cached) => {
          if (!cached || this.destroying) return;
          this.applyOriginalCached(i, media);
        })
        .catch(() => undefined);
    }
  }

  /** Mark a slide's original as durably cached and paint the real src when the pager shows it. */
  private applyOriginalCached(i: number, media: GallerySlide): void {
    this.cachedOriginals.update(
      (current) => new Set([...current, this.downloads.key(media)]),
    );
    if (!this.isSlideReady(i)) return;
    delete this.photoSwipeSlides[i].html;
    this.photoSwipeSlides[i].src = this.platform.mediaUrl.assetUrl(
      media.resource.url,
    );
    this.photoSwipeSlides[i].msrc = this.previewUrl(i);
    this.pswp?.refreshSlideContent(i);
  }

  ngOnDestroy(): void {
    this.destroying = true;
    this.unsubscribeMediaEntries();
    this.controls.destroy();
    for (const media of this.slides()) {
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
    const slides = this.slides();
    if (index < 0 || index >= slides.length) return;
    if (this.pswp) {
      this.pswp.goTo(index);
    } else {
      this.index.set(index);
      this.controls.visible.set(true);
    }
  }

  requestBack(): void {
    const player = this.videoPlayers.get(this.index());
    if (player?.fullscreen) player.fullscreen = false;
    else if (player?.fullscreenWeb) player.fullscreenWeb = false;
    else if (this.controls.info()) this.toggleInfo();
    else if (this.pswp) this.pswp.close();
    else this.close.emit();
  }

  dismiss(event: MouseEvent): void {
    event.stopPropagation();
    this.pswp?.close();
  }

  toggleChrome(): void {
    if (this.controls.info()) this.toggleInfo();
    else if (this.current()?.resource.kind === 'IMAGE') this.controls.toggle();
  }

  toggleInfo(): void {
    this.controls.info.update((v) => !v);
    requestAnimationFrame(() => {
      if (!this.pswp) return;
      this.pswp.updateSize(true);
      const host = this.mount?.nativeElement.parentElement;
      host
        ?.querySelector<HTMLButtonElement>(
          this.controls.info() ? '.gv-info-close' : '.gv-info',
        )
        ?.focus({ preventScroll: true });
    });
  }

  mouseMove(event: PointerEvent): void {
    if (event.pointerType !== 'mouse' || event.buttons || this.controls.info())
      return;
    const target = event.target as HTMLElement;
    const bottom =
      window.innerHeight - event.clientY < 80 || !!target.closest('.gv-thumbs');
    this.controls.hover(bottom, !!target.closest('.gv-topbar'));
  }

  shortcut(event: KeyboardEvent): void {
    if (
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.defaultPrevented ||
      !this.pswp ||
      this.mount?.nativeElement.parentElement?.closest('[inert]')
    )
      return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.requestBack();
      return;
    }
    if (event.key === 'Tab') {
      this.controls.keyboard.set(true);
      return;
    }
    if (event.key.toLowerCase() === 'i') {
      this.toggleInfo();
      return;
    }
    if (
      this.controls.info() ||
      (event.target as HTMLElement).closest('button, input, .art-video-player')
    )
      return;
    const slide = this.pswp?.currSlide;
    if (!slide || this.current()?.resource.kind !== 'IMAGE') return;
    const zoom = slide.currZoomLevel;
    if (event.key === '0')
      slide.zoomTo(slide.zoomLevels.initial, undefined, 180);
    else if (event.key === '+' || event.key === '=')
      slide.zoomTo(zoom * 1.25, undefined, 180);
    else if (event.key === '-') slide.zoomTo(zoom / 1.25, undefined, 180);
    else return;
    event.preventDefault();
  }

  async saveCurrent(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    const media = this.current();
    if (!media || this.saving()) return;
    await this.saveMedia(media);
  }

  loadCurrent(): void {
    const media = this.current();
    if (!media || media.resource.kind !== 'IMAGE') return;
    if (this.platform.kind === 'browser') {
      const key = this.downloads.key(media);
      this.requestedOriginals.update((current) => new Set([...current, key]));
      const i = this.index();
      if (this.photoSwipeSlides[i]) {
        if (this.pswp) {
          this.webLoadingOriginals.update(
            (current) => new Set([...current, key]),
          );
        }
        delete this.photoSwipeSlides[i].html;
        this.photoSwipeSlides[i].src = this.platform.mediaUrl.assetUrl(
          media.resource.url,
        );
        this.photoSwipeSlides[i].msrc = this.previewUrl(i);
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
    const image = this.slides()[i];
    if (!image) return;
    this.retryKeys.set(i, (this.retryKeys.get(i) ?? 0) + 1);
    delete this.photoSwipeSlides[i].html;
    this.photoSwipeSlides[i].src = this.imageUrl(image, i);
    this.photoSwipeSlides[i].msrc = this.previewUrl(i);
    if (this.platform.kind === 'browser' && !this.shouldGate(i) && this.pswp) {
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
    const media = this.slides()[i];
    if (!media || media.resource.kind !== 'VIDEO') return;
    this.retryKeys.set(i, (this.retryKeys.get(i) ?? 0) + 1);
    this.destroyVideoPlayer(i);
    this.photoSwipeSlides[i].html = this.videoSlideHtml(i);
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
      const source = mediaSource(image.resource.url);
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
        // A retry can move a failed resource toward ready; drop the cached terminal state so
        // the re-observation asks the server instead of replaying the old verdict.
        this.fileProgress.invalidate(image.resource);
        this.observationRevision.update((revision) => revision + 1);
      }
    } catch {
      if (isCurrent()) this.setLoadError(i, true);
    }
  }

  private toSlide(
    image: GallerySlide,
    galleryIndex: number,
  ): PhotoSwipeSlideData {
    if (image.resource.kind === 'FILE' || image.resource.kind === 'AUDIO') {
      return {
        html: '<div class="gv-unloaded-slide"></div>',
        width: 280,
        height: 220,
        galleryIndex,
        kind: image.resource.kind,
      };
    }
    if (!this.isSlideReady(galleryIndex)) {
      return {
        html: '<div class="gv-unloaded-slide"></div>',
        width: image.resource.w,
        height: image.resource.h,
        galleryIndex,
        kind: image.resource.kind,
      };
    }
    if (image.resource.kind === 'VIDEO') {
      return {
        html: this.videoSlideHtml(galleryIndex),
        width: image.resource.w,
        height: image.resource.h,
        galleryIndex,
        kind: image.resource.kind,
      };
    }
    return {
      src: this.imageUrl(image, galleryIndex),
      msrc: this.previewUrl(galleryIndex),
      width: image.resource.w,
      height: image.resource.h,
      alt: '',
      galleryIndex,
      kind: image.resource.kind,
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

  private clearWebLoadingOriginal(media: GallerySlide): void {
    const key = this.downloads.key(media);
    if (!this.webLoadingOriginals().has(key)) return;
    this.webLoadingOriginals.update((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }

  private imageUrl(image: GallerySlide, index: number): string {
    const base = this.shouldGate(index)
      ? this.previewUrl(index)
      : this.platform.kind !== 'browser'
        ? this.downloads.displayUrl(image)
        : this.platform.mediaUrl.assetUrl(image.resource.url);
    const retryKey = this.retryKeys.get(index) ?? 0;
    if (retryKey === 0 || /^(blob:|data:)/.test(base)) return base;
    return `${base}${base.includes('?') ? '&' : '?'}_r=${retryKey}`;
  }

  private previewUrl(index: number): string {
    const media = this.slides()[index];
    const state = this.slideStatuses().get(index);
    return state
      ? mediaPreviewUrl(this.platform.mediaUrl, media.resource.url, state)
      : '';
  }

  private shouldGate(index: number): boolean {
    const media = this.slides()[index];
    const state = this.slideStatuses().get(index);
    if (state?.status !== 'ready' || state.preview !== 'thumbnail')
      return false;
    if (
      media.resource.kind !== 'IMAGE' ||
      /^(blob:|data:)/.test(media.resource.url)
    )
      return false;
    return this.platform.kind !== 'browser'
      ? !this.downloads.isLoaded(media) &&
          !this.cachedOriginals().has(this.downloads.key(media))
      : !this.requestedOriginals().has(this.downloads.key(media));
  }

  private refreshDownloadedSlides(): void {
    if (!this.pswp || this.platform.kind === 'browser') return;
    this.slides().forEach((media, i) => {
      if (
        media.resource.kind !== 'IMAGE' ||
        !this.isSlideReady(i) ||
        !this.downloads.isLoaded(media)
      )
        return;
      const url = this.downloads.displayUrl(media);
      if (this.renderedBlobUrls.get(i) === url) return;
      this.renderedBlobUrls.set(i, url);
      const slide = this.photoSwipeSlides[i];
      delete slide.html;
      slide.src = url;
      slide.msrc = this.previewUrl(i);
      this.pswp?.refreshSlideContent(i);
    });
  }

  private refreshReadySlide(index: number): void {
    const media = this.slides()[index];
    const slide = this.photoSwipeSlides[index];
    if (!media || !slide) return;
    this.setLoadError(index, false);
    this.setVideoError(index, null);
    if (media.resource.kind === 'IMAGE') {
      delete slide.html;
      slide.src = this.imageUrl(media, index);
      slide.msrc = this.previewUrl(index);
    } else if (media.resource.kind === 'VIDEO') {
      delete slide.src;
      delete slide.msrc;
      slide.html = this.videoSlideHtml(index);
    }
    this.pswp?.refreshSlideContent(index);
    if (media.resource.kind === 'VIDEO' && index === this.index()) {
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
    if (this.useNativeVideo) {
      const media = this.slides()[index];
      if (media?.resource.kind !== 'VIDEO')
        throw new Error('Video slide requires video metadata');
      const width = media.resource.w;
      const height = media.resource.h;
      const thumbnail = this.nativeVideo.thumbnailUrl(media.resource.url);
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
    const media = this.slides()[index];
    if (!container || media?.resource.kind !== 'VIDEO') return;

    if (this.videoPlayers.has(index) || this.videoPlayerMounts.has(index))
      return;
    this.videoPlayerMounts.add(index);
    try {
      if (this.isAndroidApp) {
        if (index !== this.index()) return;
        if (this.useNativeVideo) {
          await this.nativeVideo.open(media.resource.url);
          return;
        }
        const stream = await this.nativeVideo.stream(media.resource.url);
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
    media: GallerySlide,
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
        this.controls.visible.set(visible);
      }
    });
    player.on('video:pause', () => {
      if (index === this.index() && !this.videoFullscreen()) {
        this.videoPlaying.set(false);
        this.controls.visible.set(true);
      }
    });
    player.on('video:ended', () => {
      if (index === this.index()) this.videoPlaying.set(false);
    });
    const syncFullscreen = (active: boolean) => {
      if (index !== this.index()) return;
      setVideoGestureIsolation(active);
      this.videoFullscreen.set(active);
      this.controls.visible.set(!active);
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
      const data = this.photoSwipeSlides[index];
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

    const media = this.slides()[activeIndex];
    const contentElement = this.pswp?.currSlide?.content.element;
    if (media?.resource.kind === 'VIDEO' && contentElement) {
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
    const media = this.slides()[index];
    if (media?.resource.kind === 'VIDEO') await this.saveMedia(media);
  }

  private async saveMedia(media: GallerySlide): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    let notifiedProgress = false;
    let completed = false;
    const viewDownloads = () => {
      this.pswp?.close();
      this.openDownloads.emit();
    };
    const watchSub =
      this.platform.kind !== 'browser'
        ? this.downloadService
            .watchThread(this.threadId())
            .subscribe((event) => {
              if (
                event.type === 'upsert' &&
                event.task.request.path === media.resource.url
              ) {
                if (event.task.phase === 'completed') {
                  completed = true;
                } else if (
                  !notifiedProgress &&
                  event.task.phase === 'downloading' &&
                  (event.task.loaded > 0 || event.task.total !== null)
                ) {
                  notifiedProgress = true;
                  this.toast.info(
                    this.i18n.translate('gallery.downloadStarted'),
                    {
                      action: this.i18n.translate('gallery.viewDownloads'),
                      onAction: viewDownloads,
                    },
                  );
                }
              }
            })
        : undefined;
    try {
      await this.downloadService.download({
        threadId: this.threadId(),
        path: media.resource.url,
        filename: media.resource.name,
        mimeType: media.resource.mimeType,
      });
      if (this.platform.kind !== 'browser') {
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
