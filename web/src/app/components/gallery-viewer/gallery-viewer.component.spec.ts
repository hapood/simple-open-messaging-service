import type { Mock } from 'vitest';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTransloco, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom, of, Subject } from 'rxjs';
import {
  MediaFileProgressService,
  type MediaFileProgress,
} from '../../services/media-file-progress.service';
import { MEDIA_STATUS, type GallerySlide } from './gallery-media';
import type { ImageDownloadTask } from '../../services/image-download.service';
import { ImageDownloadService } from '../../services/image-download.service';
import { DownloadService } from '../../services/download.service';
import { MsgService } from '../../services/message.service';
import { ToastService } from '../../services/toast.service';

import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { GalleryViewerComponent } from './gallery-viewer.component';

describe('GalleryViewerComponent — deferred image actions', () => {
  const media: GallerySlide = {
    attachment: 0,
    resource: {
      kind: 'IMAGE',
      url: '/uploads/photo.jpg',
      w: 800,
      h: 600,
      size: 1536,
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
    },
    creator: { account: 'Alice', namespaceId: 0 },
    createdAt: 1700000000000,
    seq: 42,
  };
  let downloads: FakeGalleryDownloads;
  let toast: {
    info: Mock;
    warn: Mock;
  };

  beforeEach(async () => {
    downloads = new FakeGalleryDownloads();
    toast = {
      info: vi.fn().mockName('info'),
      warn: vi.fn().mockName('warn'),
    };
    TestBed.configureTestingModule({
      imports: [GalleryViewerComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        { provide: ImageDownloadService, useValue: downloads },
        {
          provide: MediaFileProgressService,
          useValue: {
            observe: vi.fn(() =>
              of({
                status: 'ready',
                preview: 'thumbnail',
                loaded: 100,
                total: 100,
                bytesPerSecond: null,
              }),
            ),
            snapshot: vi.fn(() => null),
            invalidate: vi.fn(),
          },
        },
        {
          provide: MsgService,
          useValue: {
            relocalizeMedia: vi.fn(() =>
              of({ code: 0, data: { status: MEDIA_STATUS.PENDING } }),
            ),
          },
        },

        {
          provide: DownloadService,
          useValue: {
            download: vi.fn(async () => undefined),
            watchThread: vi.fn(() => of({ type: 'snapshot', tasks: [] })),
          },
        },
        { provide: ToastService, useValue: toast },
      ],
    });
    const i18n = TestBed.inject(TranslocoService);
    await firstValueFrom(i18n.load('en'));
    i18n.setActiveLang('en');
  });

  it('keeps load and download as distinct intents', async () => {
    const fixture = await mount();
    const component = fixture.componentInstance;

    expect(component.currentNeedsLoad()).toBe(true);
    expect(component.formatBytes(media.resource.size)).toBe('1.5 KB');

    component.loadCurrent();
    expect(downloads.start).not.toHaveBeenCalled();
    expect(component.currentNeedsLoad()).toBe(false);

    component.saveCurrent(new MouseEvent('click'));
    expect(downloads.start).not.toHaveBeenCalled();
    expect(TestBed.inject(DownloadService).download).toHaveBeenCalledWith(
      expect.objectContaining({ path: media.resource.url, threadId: 7 }),
    );
  });

  it('requires another explicit load after reopening a Web viewer', async () => {
    const first = await mount();
    first.componentInstance.loadCurrent();
    first.destroy();
    downloads.set(task('loaded', 1536, 1536));
    const next = await mount();
    expect(next.componentInstance.currentNeedsLoad()).toBe(true);
    expect(next.componentInstance.currentOriginalPreviewTask()).toBeUndefined();
  });

  it('does not offer a second load for an original preview', async () => {
    vi.mocked(TestBed.inject(MediaFileProgressService).observe).mockReturnValue(
      of({
        status: 'ready',
        preview: 'original',
        loaded: 100,
        total: 100,
        bytesPerSecond: null,
      }),
    );
    const fixture = await mount();
    expect(fixture.componentInstance.currentNeedsLoad()).toBe(false);
    expect(fixture.nativeElement.querySelector('.gv-load-button')).toBeNull();
  });

  it('preserves the actual MIME type when saving media', async () => {
    const component = create([
      {
        ...media,
        resource: {
          ...media.resource,
          url: '/uploads/animation.webp',
          mimeType: 'image/webp',
          name: 'animation.webp',
        },
      },
    ]);
    await component.saveCurrent(new MouseEvent('click'));
    expect(TestBed.inject(DownloadService).download).toHaveBeenCalledWith(
      expect.objectContaining({
        mimeType: 'image/webp',
        filename: 'animation.webp',
      }),
    );
  });

  it('does not infer a file format from the media category', async () => {
    const component = create([media]);
    await component.saveCurrent(new MouseEvent('click'));
    expect(TestBed.inject(DownloadService).download).toHaveBeenCalledWith(
      expect.objectContaining({
        mimeType: 'image/jpeg',
        filename: 'photo.jpg',
      }),
    );
  });

  it('does not infer download completion from unrelated image cache tasks', async () => {
    const component = create();
    downloads.set(task('loaded', 1536, 1536));
    TestBed.flushEffects();
    await Promise.resolve();
    expect(toast.info).not.toHaveBeenCalled();

    downloads.tasks.set([...downloads.tasks()]);
    TestBed.flushEffects();
    await Promise.resolve();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('notifies when saving media without closing the immersive viewer', async () => {
    const component = create();
    const close = vi.fn();
    component.close.subscribe(close);
    await component.saveCurrent(new MouseEvent('click'));
    expect(toast.info).toHaveBeenCalledWith('Download started');
    expect(close).not.toHaveBeenCalled();
  });

  it('shows original-image download progress and supports cancellation', async () => {
    const fixture = await mount([media]);
    Object.defineProperty(fixture.componentInstance, 'browser', {
      value: false,
    });
    downloads.set(task('downloading', 512, 1536));
    fixture.detectChanges();
    await fixture.whenStable();

    const progress = fixture.nativeElement.querySelector('.gv-load-progress');
    expect(progress).not.toBeNull();
    expect(progress.textContent).toContain('Loading original');
    expect(progress.textContent).toContain('33%');
    expect(
      progress
        .querySelector('[role="progressbar"]')
        .getAttribute('aria-valuenow'),
    ).toBe('33');

    progress.querySelector('.gv-load-cancel').click();
    expect(downloads.cancel).toHaveBeenCalledWith(media);
    fixture.destroy();
  });

  it('shows thumbnails for paused video and hides them while video is playing', () => {
    const component = create([
      media,
      {
        attachment: 0,
        resource: {
          kind: 'VIDEO',
          duration: 12,
          size: 4096,
          name: 'clip.mp4',
          mimeType: 'video/mp4',
          url: '/uploads/clip.mp4',
          w: 1280,
          h: 720,
        },
        creator: { account: 'Alice', namespaceId: 0 },
        createdAt: 1700000000000,
        seq: 43,
      },
    ]);

    expect(component.showThumbs()).toBe(true);
    component.index.set(1);
    expect(component.currentIsVideo()).toBe(true);
    expect(component.showThumbs()).toBe(true);
    component.videoPlaying.set(true);
    expect(component.showThumbs()).toBe(false);
    component.videoPlaying.set(false);
    expect(component.showThumbs()).toBe(true);
  });

  it('uses one shared visibility state for the viewer chrome and keeps load action visible after auto-hide timeout', () => {
    vi.useFakeTimers();
    try {
      const component = create();
      component.controls.reveal();

      expect(component.chromeVisible()).toBe(true);
      expect(component.loadOverlayVisible()).toBe(true);

      vi.advanceTimersByTime(3000);
      expect(component.chromeVisible()).toBe(false);
      expect(component.loadOverlayVisible()).toBe(true);

      // First explicit tap after auto-hide reveals topbar chrome again.
      component.toggleChrome();
      expect(component.chromeVisible()).toBe(true);
      expect(component.loadOverlayVisible()).toBe(true);

      // Explicit tap while chrome is visible enters pure-view mode and hides load action too.
      component.toggleChrome();
      expect(component.chromeVisible()).toBe(false);
      expect(component.loadOverlayVisible()).toBe(false);

      component.toggleChrome();
      expect(component.chromeVisible()).toBe(true);
      expect(component.loadOverlayVisible()).toBe(true);
      component.controls.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves normal video gestures to PhotoSwipe and isolates them only in fullscreen', () => {
    const component = create();
    const parent = document.createElement('div');
    const container = document.createElement('div');
    parent.append(container);
    const pointerDown = vi.fn().mockName('pointerDown');
    parent.addEventListener('pointerdown', pointerDown);
    const setIsolation = (
      component as unknown as {
        prepareVideoGestureIsolation(
          element: HTMLElement,
        ): (active: boolean) => void;
      }
    ).prepareVideoGestureIsolation(container);

    container.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(pointerDown).toHaveBeenCalledTimes(1);

    setIsolation(true);
    container.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(pointerDown).toHaveBeenCalledTimes(1);

    setIsolation(false);
    container.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(pointerDown).toHaveBeenCalledTimes(2);
  });

  it('fully destroys an inactive video player so its media resources are released', () => {
    const component = create();
    const destroy = vi.fn().mockName('destroy');
    const internals = component as unknown as {
      videoPlayers: Map<
        number,
        {
          destroy(clearHtml: boolean): void;
        }
      >;
      destroyVideoPlayer(index: number): void;
    };
    internals.videoPlayers.set(1, { destroy });

    internals.destroyVideoPlayer(1);

    expect(destroy).toHaveBeenCalledTimes(1);

    expect(destroy).toHaveBeenCalledWith(true);
    expect(internals.videoPlayers.has(1)).toBe(false);
  });

  it('destroys video A on image switch and rebuilds it only when returning', () => {
    const video: GallerySlide = {
      attachment: 0,
      resource: {
        kind: 'VIDEO',
        duration: 12,
        size: 4096,
        name: 'clip.mp4',
        mimeType: 'video/mp4',
        url: '/uploads/a.mp4',
        w: 1280,
        h: 720,
      },
      creator: { account: 'Alice', namespaceId: 0 },
      createdAt: 1700000000000,
      seq: 43,
    };
    const component = create([video, media]);
    TestBed.flushEffects();
    const destroy = vi.fn().mockName('destroy');
    const contentElement = document.createElement('div');
    const internals = component as unknown as {
      videoPlayers: Map<
        number,
        {
          destroy(clearHtml: boolean): void;
          play(): Promise<void>;
        }
      >;
      pswp: {
        currSlide: {
          content: {
            element: HTMLElement;
          };
        };
        destroy(): void;
      };
      activateVideo(index: number): void;
      mountVideoPlayer(element: HTMLElement, index: number): Promise<void>;
    };
    internals.videoPlayers.set(0, {
      destroy,
      play: () => Promise.resolve(),
    });

    component.index.set(1);
    internals.activateVideo(1);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledWith(true);
    expect(internals.videoPlayers.size).toBe(0);

    internals.pswp = {
      currSlide: { content: { element: contentElement } },
      destroy: () => undefined,
    };
    const mount = vi
      .spyOn(internals, 'mountVideoPlayer')
      .mockResolvedValue(undefined);
    component.index.set(0);
    internals.activateVideo(0);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(mount).toHaveBeenCalledWith(contentElement, 0);
  });

  it('starts the active Android video through Rust without a second play-button tap', async () => {
    const video: GallerySlide = {
      attachment: 0,
      resource: {
        kind: 'VIDEO',
        duration: 12,
        size: 4096,
        name: 'clip.mp4',
        mimeType: 'video/mp4',
        url: '/uploads/video',
        w: 1080,
        h: 1920,
      },
      creator: { account: 'Alice', namespaceId: 0 },
      createdAt: 1700000000000,
      seq: 43,
    };
    const component = create([video, video]);
    Object.defineProperty(component, 'isAndroidApp', { value: true });
    const stream = {
      streamUrl: 'http://localhost:1234/video/capability',
    };
    const internals = component as unknown as {
      nativeVideo: { stream(path: string): Promise<typeof stream> };
      mountVideoPlayer(element: HTMLElement, index: number): Promise<void>;
      createVideoPlayer(
        element: HTMLElement,
        media: GallerySlide,
        index: number,
        local: typeof stream,
      ): Promise<void>;
    };
    const request = vi
      .spyOn(internals.nativeVideo, 'stream')
      .mockResolvedValue(stream);
    const mount = vi
      .spyOn(internals, 'createVideoPlayer')
      .mockResolvedValue(undefined);
    const container = document.createElement('div');
    container.className = 'gv-slide-video';
    document.body.append(container);
    try {
      await internals.mountVideoPlayer(container, 1);
      expect(request).not.toHaveBeenCalled();
      await internals.mountVideoPlayer(container, 0);
      expect(request).toHaveBeenCalledWith(video.resource.url);
      expect(mount).toHaveBeenCalledWith(container, video, 0, stream);
    } finally {
      container.remove();
    }
  });

  it('destroys every mounted player when the viewer closes', () => {
    const component = create();
    const destroyA = vi.fn().mockName('destroyA');
    const destroyB = vi.fn().mockName('destroyB');
    const internals = component as unknown as {
      videoPlayers: Map<
        number,
        {
          destroy(clearHtml: boolean): void;
        }
      >;
      destroyVideoPlayers(): void;
    };
    internals.videoPlayers.set(0, { destroy: destroyA });
    internals.videoPlayers.set(2, { destroy: destroyB });

    internals.destroyVideoPlayers();

    expect(destroyA).toHaveBeenCalledTimes(1);

    expect(destroyA).toHaveBeenCalledWith(true);
    expect(destroyB).toHaveBeenCalledTimes(1);
    expect(destroyB).toHaveBeenCalledWith(true);
    expect(internals.videoPlayers.size).toBe(0);
  });

  it('renders video errors inside the player with an error-specific action', () => {
    const component = create();
    const internals = component as unknown as {
      videoErrorLayers: Map<number, HTMLElement>;
      createVideoErrorLayer(index: number): HTMLElement;
      setVideoError(index: number, error: 'network' | 'unsupported'): void;
      retryVideoAt(index: number): void;
      saveVideo(index: number): Promise<void>;
    };
    const layer = internals.createVideoErrorLayer(0);
    internals.videoErrorLayers.set(0, layer);
    const retry = vi
      .spyOn(internals, 'retryVideoAt')
      .mockReturnValue(undefined);
    const save = vi.spyOn(internals, 'saveVideo').mockResolvedValue(undefined);
    const action = layer.querySelector<HTMLButtonElement>(
      '.gv-video-error__action',
    )!;

    internals.setVideoError(0, 'network');
    expect(layer.hidden).toBe(false);
    expect(layer.textContent).toContain(
      "Video couldn't be loaded. Check your connection and try again.",
    );
    expect(action.textContent).toBe('Retry');
    action.click();
    expect(retry).toHaveBeenCalledWith(0);

    internals.setVideoError(0, 'unsupported');
    expect(layer.textContent).toContain(
      "This video format or codec isn't supported on this device.",
    );
    expect(action.textContent).toBe('Download video');
    action.click();
    expect(save).toHaveBeenCalledWith(0);
  });

  it('mounts an independent thumbnail cell for every visual resource beyond six items', async () => {
    const observe = TestBed.inject(MediaFileProgressService).observe;
    const fixture = TestBed.createComponent(GalleryViewerComponent);
    const slides = Array.from({ length: 8 }, (_, index) => ({
      ...media,
      seq: index + 1,
    }));
    fixture.componentRef.setInput('slides', slides);
    fixture.componentRef.setInput('threadId', 7);
    fixture.componentRef.setInput('startIndex', 0);
    // Isolate rail composition from the original-media player lifecycle.
    vi.spyOn(fixture.componentInstance, 'ngAfterViewInit').mockImplementation(
      () => undefined,
    );
    fixture.detectChanges();
    await fixture.whenStable();
    expect(
      fixture.nativeElement.querySelectorAll('.gv-thumb app-album-media-cell'),
    ).toHaveLength(8);
    // Eight rail cells plus the eight slide-level detail observers subscribe via the shared service.
    expect(observe).toHaveBeenCalledTimes(16);
    fixture.destroy();
  });

  const managedMedia: GallerySlide = {
    ...media,
    resource: {
      ...media.resource,
      url: `/uploads/msg-assets/aa/aa/${'a'.repeat(64)}?threadId=7&seq=42`,
    },
    seq: 999,
  };

  it('retries the authorizing carrier rather than the snapshot display ID', async () => {
    const fixture = await mount([managedMedia]);
    fixture.componentRef.setInput('threadId', 0);
    const observe = vi.mocked(TestBed.inject(MediaFileProgressService).observe);
    const before = observe.mock.calls.length;
    await fixture.componentInstance.relocalizeCurrent();
    await fixture.whenStable();
    expect(
      TestBed.inject(MsgService).relocalizeMedia,
    ).toHaveBeenCalledExactlyOnceWith(7, 42);
    expect(observe).toHaveBeenCalledTimes(before + 1);
    fixture.destroy();
  });

  it('keeps download history in the opening context without rewriting the authorized URL', async () => {
    const fixture = await mount([managedMedia]);
    fixture.componentRef.setInput('threadId', 0);
    await fixture.componentInstance.saveCurrent(new MouseEvent('click'));
    expect(
      TestBed.inject(DownloadService).download,
    ).toHaveBeenCalledExactlyOnceWith({
      threadId: 0,
      path: managedMedia.resource.url,
      filename: managedMedia.resource.name,
      mimeType: managedMedia.resource.mimeType,
    });
    fixture.destroy();
  });

  it('does not reopen progress when localization retry is rejected', async () => {
    vi.mocked(TestBed.inject(MsgService).relocalizeMedia).mockReturnValue(
      of({ code: 1, message: 'retry rejected' }),
    );
    const fixture = await mount([managedMedia]);
    const observe = vi.mocked(TestBed.inject(MediaFileProgressService).observe);
    const before = observe.mock.calls.length;
    await fixture.componentInstance.relocalizeCurrent();
    await fixture.whenStable();
    expect(observe).toHaveBeenCalledTimes(before);
    expect(fixture.componentInstance.loadErrors().has(0)).toBe(true);
    fixture.destroy();
  });

  it('ignores retry completion for the observation of a different current file', async () => {
    const response = new Subject<{
      code: number;
      message: string;
      data: { status: 'pending' };
    }>();
    vi.mocked(TestBed.inject(MsgService).relocalizeMedia).mockReturnValue(
      response,
    );
    const fixture = await mount([
      managedMedia,
      {
        ...media,
        resource: { ...media.resource, url: '/uploads/other.jpg' },
        seq: 43,
      },
    ]);
    const pending = fixture.componentInstance.relocalizeCurrent();
    fixture.componentInstance.goTo(1);
    await fixture.whenStable();
    const observe = vi.mocked(TestBed.inject(MediaFileProgressService).observe);
    const before = observe.mock.calls.length;
    response.next({ code: 0, message: '', data: { status: 'pending' } });
    await pending;
    await fixture.whenStable();
    expect(observe).toHaveBeenCalledTimes(before);
    expect(fixture.componentInstance.current()?.seq).toBe(43);
    fixture.destroy();
  });

  it('ignores an older retry failure after a newer retry succeeds', async () => {
    const older = new Subject<{ code: number; message: string }>();
    const retry = vi.mocked(TestBed.inject(MsgService).relocalizeMedia);
    retry.mockReturnValueOnce(older);
    const fixture = await mount([managedMedia]);
    const pending = fixture.componentInstance.relocalizeCurrent();
    await fixture.componentInstance.relocalizeCurrent();
    await fixture.whenStable();
    older.next({ code: 1, message: 'obsolete rejection' });
    await pending;
    expect(fixture.componentInstance.loadErrors().size).toBe(0);
    fixture.destroy();
  });

  it('ignores localization errors after the viewer is destroyed', async () => {
    const response = new Subject<{ code: number; message: string }>();
    vi.mocked(TestBed.inject(MsgService).relocalizeMedia).mockReturnValueOnce(
      response,
    );
    const fixture = await mount([managedMedia]);
    const pending = fixture.componentInstance.relocalizeCurrent();
    fixture.destroy();
    response.error(new Error('late network failure'));
    await pending;
    expect(fixture.componentInstance.loadErrors().size).toBe(0);
  });

  it('shows only server speed in the detail mask', async () => {
    const progress = new Subject<MediaFileProgress>();
    vi.mocked(TestBed.inject(MediaFileProgressService).observe).mockReturnValue(
      progress,
    );
    const fixture = await mount([
      { ...media, resource: { ...media.resource, kind: 'FILE' } },
    ]);
    downloads.set(task('downloading', 700, 1000));
    progress.next({
      status: 'downloading',
      loaded: 50,
      total: 100,
      bytesPerSecond: 2048,
    });
    await fixture.whenStable();
    expect(
      fixture.nativeElement.querySelector('.gv-server-download .speed')
        .textContent,
    ).toBe('2.0 KB/s');
    expect(
      fixture.nativeElement
        .querySelector('.gv-server-download [role="progressbar"]')
        .getAttribute('aria-valuenow'),
    ).toBe('50');
    progress.next({
      status: 'ready',
      preview: null,
      loaded: 100,
      total: 100,
      bytesPerSecond: null,
    });
    await fixture.whenStable();
    expect(
      fixture.nativeElement.querySelector('.gv-server-download'),
    ).toBeNull();
    expect(fixture.nativeElement.querySelector('.gv-load-progress')).toBeNull();
    fixture.destroy();
    expect(progress.observed).toBe(false);
  });

  it('switches type-specific metadata and uses the same original-file download action', async () => {
    const file: GallerySlide = {
      attachment: 0,
      resource: {
        kind: 'FILE',
        url: '/uploads/report.pdf',
        name: 'report.pdf',
        size: 2048,
        mimeType: 'application/pdf',
      },
      creator: { account: 'Alice', namespaceId: 0 },
      createdAt: 1700000000000,
      seq: 43,
    };
    const audio: GallerySlide = {
      attachment: 0,
      resource: {
        kind: 'AUDIO',
        url: '/uploads/voice.ogg',
        name: 'voice.ogg',
        size: 4096,
        mimeType: 'audio/ogg',
        duration: 12,
      },
      creator: { account: 'Alice', namespaceId: 17 },
      createdAt: 1700000001000,
      seq: 44,
    };
    const fixture = await mount([media, file, audio]);
    const component = fixture.componentInstance;
    const metadata = () =>
      fixture.nativeElement.querySelector('app-attachment-metadata')
        .textContent;
    expect(
      fixture.nativeElement.querySelector('app-attachment-metadata'),
    ).toBeNull();
    component.toggleInfo();
    await fixture.whenStable();
    expect(metadata()).toContain('800 × 600');
    component.goTo(1);
    await fixture.whenStable();
    expect(metadata()).toContain('report.pdf');
    expect(metadata()).not.toContain('application/pdf');
    expect(metadata()).not.toContain('Alice');
    expect(metadata()).not.toContain('2023-11-');
    expect(metadata()).not.toContain('800 × 600');
    expect(
      fixture.nativeElement.querySelector('.gv-file-content'),
    ).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.gv-load-button')).toBeNull();
    expect(
      fixture.nativeElement.querySelector('.gv-file-download'),
    ).not.toBeNull();
    fixture.nativeElement.querySelector('.gv-file-download').click();
    expect(TestBed.inject(DownloadService).download).toHaveBeenCalledWith({
      threadId: 7,
      path: file.resource.url,
      filename: file.resource.name,
      mimeType: file.resource.mimeType,
    });
    component.goTo(2);
    await fixture.whenStable();
    expect(metadata()).toContain('voice.ogg');
    expect(metadata()).not.toContain('Alice');
    expect(metadata()).toContain('0:12');
    expect(fixture.nativeElement.querySelector('.gv-file-content')).toBeNull();
    expect(
      fixture.nativeElement
        .querySelector('.gv-audio-content audio')
        .getAttribute('src'),
    ).toBe(audio.resource.url);
    component.goTo(1);
    await fixture.whenStable();
    expect(
      fixture.nativeElement.querySelector('.gv-audio-content audio'),
    ).toBeNull();
    fixture.destroy();
  });

  async function mount(slides: GallerySlide[] = [media]) {
    const fixture = TestBed.createComponent(GalleryViewerComponent);
    fixture.componentRef.setInput('slides', slides);
    fixture.componentRef.setInput('startIndex', 0);
    fixture.componentRef.setInput('threadId', 7);
    vi.spyOn(fixture.componentInstance, 'ngAfterViewInit').mockImplementation(
      () => undefined,
    );
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture;
  }

  function create(slides: GallerySlide[] = [media]): GalleryViewerComponent {
    const fixture = TestBed.createComponent(GalleryViewerComponent);
    fixture.componentRef.setInput('slides', slides);
    fixture.componentRef.setInput('startIndex', 0);
    fixture.componentRef.setInput('threadId', 7);
    return fixture.componentInstance;
  }

  function task(
    status: ImageDownloadTask['status'],
    loaded: number,
    total: number,
  ): ImageDownloadTask {
    return {
      key: downloads.key(media),
      threadId: 7,
      seq: 42,
      url: media.resource.url,
      name: 'photo.jpg',
      expectedSize: 1536,
      loaded,
      total,
      status,
      blobUrl: status === 'loaded' ? 'blob:photo' : null,
      startedAt: 1,
    };
  }
});

class FakeGalleryDownloads {
  readonly tasks = signal<ImageDownloadTask[]>([]);
  readonly start = vi.fn().mockName('start');
  readonly cancel = vi.fn().mockName('cancel');
  readonly retry = vi.fn().mockName('retry');
  private current: ImageDownloadTask | undefined;

  key(media: Pick<GallerySlide, 'seq' | 'resource'>): string {
    return `${media.seq}:${media.resource.url}`;
  }

  task(): ImageDownloadTask | undefined {
    this.tasks();
    return this.current;
  }

  displayUrl(media: GallerySlide): string {
    return this.current?.blobUrl ?? media.resource.url;
  }

  isLoaded(): boolean {
    return Boolean(this.current?.blobUrl);
  }

  set(task: ImageDownloadTask): void {
    this.current = task;
    this.tasks.set([task]);
  }
}
