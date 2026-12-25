import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { Subject, of } from 'rxjs';
import { beforeEach, expect, it, vi } from 'vitest';
import { directShowcaseMessages } from '../../../../playground/showcase-fixtures';
import type {
  AlbumEntry,
  MessageEntry,
} from '../../../lib/chat-box/chatbox-entry.contract';
import {
  MediaFileProgressService,
  type MediaFileProgress,
} from '../../../services/media-file-progress.service';
import { parseSourceMessage } from '../../message-thread/source-message';
import type { GalleryEntry } from '../media-content';
import type { MessageTombs } from '../message-entry.directive';
import { MediaRowComponent } from './media-row.component';

const image = (seq: number) => ({
  kind: 'IMAGE' as const,
  url: `/photo-${seq}.png`,
  name: 'photo.png',
  mimeType: 'image/png',
  size: 1024,
  w: 640,
  h: 480,
});
const video = {
  ...image(2),
  kind: 'VIDEO' as const,
  url: '/clip.mp4',
  name: 'clip.mp4',
  mimeType: 'video/mp4',
  duration: 12,
};
const audio = {
  kind: 'AUDIO' as const,
  url: '/voice.ogg',
  name: 'voice.ogg',
  mimeType: 'audio/ogg',
  size: 1024,
  duration: 12,
};
const file = {
  kind: 'FILE' as const,
  url: '/empty.abc',
  name: 'empty.abc',
  mimeType: 'application/x-abc',
  size: 0,
};
const ready = {
  status: 'ready',
  preview: 'thumbnail',
  loaded: 100,
  total: 100,
  bytesPerSecond: null,
} as const;
const observe = vi.fn<MediaFileProgressService['observe']>();

beforeEach(() => {
  observe
    .mockReset()
    .mockImplementation(({ url }) =>
      of({
        ...ready,
        preview: url === file.url || url === audio.url ? null : 'thumbnail',
      }),
    );
  TestBed.configureTestingModule({
    imports: [
      MediaRowComponent,
      TranslocoTestingModule.forRoot({
        langs: { en: { 'chat.mediaCount.file': '{{count}} files' } },
        translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
      }),
    ],
    providers: [{ provide: MediaFileProgressService, useValue: { observe } }],
  });
});

function render(
  content: GalleryEntry | { items: GalleryEntry[] },
  ...others: GalleryEntry[]
) {
  const fixture = TestBed.createComponent(MediaRowComponent);
  const message = (resource: typeof content, seq: number) =>
    parseSourceMessage({
      ...directShowcaseMessages[1],
      threadId: 7,
      seq,
      contentType: 'items' in resource ? 'GALLERY' : resource.kind,
      content: JSON.stringify(resource),
    });
  const first = message(content, 1);
  const common = {
    renderId: 'media',
    selections: signal(new Set<number>()),
    view: {
      isSelf: true,
      isShowHead: false,
      hasAvatarColumn: false,
      isGroupStart: true,
      groupPosition: 'single' as const,
    },
  };
  const entry: MessageEntry | AlbumEntry = others.length
    ? {
        ...common,
        kind: 'album',
        messages: [first, ...others.map((item, i) => message(item, i + 2))],
      }
    : { ...common, kind: 'message', message: first };
  const binding = new AbortController();
  fixture.componentRef.setInput('entry', entry);
  fixture.componentRef.setInput('bindingSignal', binding.signal);
  fixture.componentRef.setInput('tombs', new Subject<MessageTombs>());
  const opened = vi.fn();
  fixture.componentInstance.openGallery.subscribe(opened);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const cells = root.querySelectorAll<HTMLElement>('app-album-media-cell');
  return { fixture, root, cells, opened, binding };
}

it.each([image(1), video])(
  'keeps persisted $kind rows free of send controls after remount',
  (resource) => {
    for (let i = 0; i < 2; i++) {
      const { root, fixture } = render(resource);
      expect(root.querySelector('.msg-self')).not.toBeNull();
      expect(
        root.querySelector('.msg-status,.msg-failed-actions,.msg-sending'),
      ).toBeNull();
      fixture.destroy();
    }
  },
);

it('opens the selected album member by seq and ignores events after unbinding', () => {
  const { cells, opened, binding } = render(image(1), video, image(3));
  expect(cells).toHaveLength(3);
  for (const cell of cells) {
    expect(parseFloat(cell.style.height)).toBeGreaterThan(0);
    expect(Number.isInteger(parseFloat(cell.style.height))).toBe(true);
  }
  cells[1].click();
  binding.abort();
  cells[0].click();
  expect(opened).toHaveBeenCalledExactlyOnceWith({
    seqs: [1, 2, 3],
    selectedSeq: 2,
    attachment: 0,
  });
});

it.each<MediaFileProgress>([
  { status: 'pending', loaded: 0, total: null, bytesPerSecond: null },
  { status: 'downloading', loaded: 10, total: 100, bytesPerSecond: 24 },
  { status: 'failed', loaded: 0, total: 100, bytesPerSecond: null },
  ready,
])('opens video details during $status', (progress) => {
  observe.mockReturnValue(of(progress));
  const { cells, opened } = render(video);
  cells[0].click();
  expect(opened).toHaveBeenCalledExactlyOnceWith({
    seqs: [1],
    selectedSeq: 1,
    attachment: 0,
  });
});

it('opens audio details without intercepting playback controls', async () => {
  const { fixture, root, cells, opened } = render(audio);
  await fixture.whenStable();
  const playBtn = root.querySelector<HTMLButtonElement>('.ap-btn')!;
  expect(root.querySelector('.ap-rate')).toBeNull();
  const audioEl = root.querySelector<HTMLAudioElement>('audio')!;
  vi.spyOn(audioEl, 'play').mockImplementation(async () => {
    audioEl.dispatchEvent(new Event('play'));
  });
  playBtn.click();
  await fixture.whenStable();
  const rate = root.querySelector<HTMLButtonElement>('.ap-rate')!;
  expect(rate).not.toBeNull();
  rate.click();
  await fixture.whenStable();
  expect(rate.textContent).toContain('1.5');
  const enter = () =>
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
  rate.dispatchEvent(enter());
  expect(opened).not.toHaveBeenCalled();
  cells[0].dispatchEvent(enter());
  expect(opened).toHaveBeenCalledExactlyOnceWith({
    seqs: [1],
    selectedSeq: 1,
    attachment: 0,
  });
});

it('observes each album resource independently without changing row height', async () => {
  const first = new Subject<MediaFileProgress>();
  const second = new Subject<MediaFileProgress>();
  observe.mockImplementation(({ url }) =>
    url === image(1).url ? first : second,
  );
  const { fixture, root, cells } = render(image(1), image(2));
  const height = root.offsetHeight;
  first.next({ ...ready, preview: 'original' });
  second.next({
    status: 'downloading',
    loaded: 50,
    total: 100,
    bytesPerSecond: 2048,
  });
  await fixture.whenStable();
  expect(cells[0].querySelector('.mask')).toBeNull();
  expect(
    cells[1]
      .querySelector('[role="progressbar"]')
      ?.getAttribute('aria-valuenow'),
  ).toBe('50');
  expect(root.querySelector('.speed')).toBeNull();
  second.next(ready);
  await fixture.whenStable();
  expect(root.querySelector('.mask')).toBeNull();
  expect(root.offsetHeight).toBe(height);
  fixture.destroy();
  expect(first.observed || second.observed).toBe(false);
});

it('keeps the file caption clear of the icon and progress surface', async () => {
  const progress = new Subject<MediaFileProgress>();
  observe.mockReturnValue(progress);
  const { fixture, root, cells, opened } = render(file);
  const caption = root.querySelector<HTMLElement>('.msg-media-file')!;
  const height = root.offsetHeight;
  expect(caption.textContent).toContain(file.name);
  expect(root.querySelector('.msg-media-size')?.textContent).toBe('0 B');
  expect(caption.offsetTop).toBeGreaterThan(cells[0].offsetHeight / 2 + 22);
  expect(caption.offsetHeight).toBe(20);
  expect(getComputedStyle(caption).pointerEvents).toBe('none');
  expect(root.querySelector('[role="progressbar"]')).not.toBeNull();
  progress.next({
    status: 'failed',
    loaded: 0,
    total: 0,
    bytesPerSecond: null,
  });
  await fixture.whenStable();
  expect(root.querySelector('.mask .error-icon')).not.toBeNull();
  progress.next({ ...ready, preview: null, loaded: 0, total: 0 });
  await fixture.whenStable();
  expect(root.querySelector('.mask')).toBeNull();
  expect(root.querySelector('.unknown-mark')).not.toBeNull();
  expect(root.offsetHeight).toBe(height);
  cells[0].click();
  expect(opened).toHaveBeenCalledExactlyOnceWith({
    seqs: [1],
    selectedSeq: 1,
    attachment: 0,
  });
});

it.each([6, 7, 8, 10, 104, 105])(
  'paints at most six slots for %s attachments',
  (count) => {
    const items = Array.from({ length: count }, (_, i) => image(i + 1));
    const { root, cells } = render({ items });
    const slots = root.querySelectorAll('.msg-gallery-icon');
    expect(slots).toHaveLength(6);
    expect(cells).toHaveLength(count > 6 ? 5 : 6);
    expect(observe.mock.calls.map(([request]) => request.url)).toEqual(
      items.slice(0, cells.length).map((item) => item.url),
    );
    if (count > 6) {
      expect(slots[5].textContent?.trim()).toBe(
        count > 104 ? '…' : `+${count - 5}`,
      );
      expect(
        slots[5].querySelector('app-album-media-cell,[role="progressbar"]'),
      ).toBeNull();
    }
    expect(
      root.querySelector<HTMLElement>('.msg-gallery-row')!.offsetHeight,
    ).toBe(62);
    expect(root.querySelector('.msg-media-meta-count')?.textContent).toContain(
      String(count),
    );
  },
);

it('opens mixed GALLERY as one message with its total byte size', () => {
  const { root, opened, cells } = render({
    items: [{ ...file, size: 1024 }, audio, image(1), video],
  });
  expect(cells).toHaveLength(4);
  expect(observe).toHaveBeenCalledTimes(4);
  expect(root.querySelector('.speed')).toBeNull();
  expect(root.querySelector('.msg-media-meta-count')?.textContent).toContain(
    '4.0 KB',
  );
  root.querySelector<HTMLButtonElement>('.msg-gallery-row')!.click();
  expect(opened).toHaveBeenCalledExactlyOnceWith({
    seqs: [1],
    selectedSeq: 1,
    attachment: 0,
  });
});
