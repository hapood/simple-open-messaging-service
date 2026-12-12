import {
  createComponent,
  EnvironmentInjector,
  provideZonelessChangeDetection,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  provideTransloco,
  provideTranslocoTranspiler,
} from '@jsverse/transloco';
import { CspSafeIcuTranspiler } from '../../../i18n/csp-safe-icu.transpiler';
import { InlineTranslocoLoader } from '../../../i18n/transloco.loader';
import { DialogService } from '../../../services/dialog.service';
import { ImageDownloadService } from '../../../services/image-download.service';
import { LinkCardService } from '../../../services/link-card.service';

import type { ChatMsgData } from '../chat-item';
import { TextRowComponent } from './text-row.component';

function message(quote: ChatMsgData['quote']): ChatMsgData {
  return {
    type: 'msg',
    msgId: 2,
    creator: JSON.stringify([0, 'me']),
    isSelf: false,
    name: 'Bob',
    text: 'reply',
    time: '12:00',
    contentType: 'PURE_TEXT',
    images: null,
    file: null,
    createdAtMs: 1700000000000,
    quote,
  };
}

describe('TextRowComponent — forwarded quote navigation', () => {
  it('keeps a missing origin target clickable without fetching a preview', async () => {
    const anchor = { kind: 'origin' as const, namespaceId: 3, originSeq: 4 };
    const ref = mount({
      ...message({ kind: 'jumpable', anchor }),
      threadId: 7,
    });
    await TestBed.tick();
    const targets: unknown[] = [];
    ref.instance.quoteJump.subscribe((target) => targets.push(target));
    (ref.location.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('button.msg-quote')!
      .click();
    expect(targets).toEqual([anchor]);
    ref.destroy();
  });
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        provideTranslocoTranspiler(CspSafeIcuTranspiler),
        {
          provide: ImageDownloadService,
          useValue: { thumbnailUrl: ({ src }: { src: string }) => src },
        },
        {
          provide: LinkCardService,
          useValue: { matchFirst: () => null },
        },
        {
          provide: DialogService,
          useValue: { popupDlg: () => undefined },
        },
      ],
    });
  });

  function mount(data: ChatMsgData) {
    const ref = createComponent(TextRowComponent, {
      environmentInjector: TestBed.inject(EnvironmentInjector),
    });
    ref.setInput('data', data);
    ref.changeDetectorRef.detectChanges();
    const host = ref.location.nativeElement as HTMLElement;
    document.body.appendChild(host);
    ref.onDestroy(() => host.remove());
    return ref;
  }

  it('emits the bundle-local target id when the quoted message was forwarded', () => {
    const ref = mount(
      message({ kind: 'jumpable', author: 'Alice', body: 'original', seq: 1 }),
    );
    const targets: import('../../../services/history-anchor').HistoryAnchor[] =
      [];
    const subscription = ref.instance.quoteJump.subscribe((id) =>
      targets.push(id),
    );

    (ref.location.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.msg-quote')!
      .click();

    expect(targets).toEqual([{ kind: 'local', seq: 1 }]);
    subscription.unsubscribe();
    ref.destroy();
  });

  it('renders a tombstoned quote as a coordinate-only clickable jump', () => {
    const ref = mount(
      message({
        kind: 'jumpable',
        seq: 1,
        author: 'Alice',
        body: 'secret',
        image: '/old.jpg',
        imageShape: 'thumbnail',
        contentType: 'GALLERY',
      }),
    );
    const host = ref.location.nativeElement as HTMLElement;
    const targets: import('../../../services/history-anchor').HistoryAnchor[] =
      [];
    ref.instance.quoteJump.subscribe((seq) => targets.push(seq));
    // The source became a tombstone: the producer strips the quote down to the
    // jump coordinate, so no preview metadata survives.
    ref.setInput('data', {
      ...ref.instance.data(),
      quote: { kind: 'jumpable', seq: 1 },
    });
    ref.changeDetectorRef.detectChanges();
    const quote = host.querySelector<HTMLElement>('.msg-quote')!;
    expect(quote.textContent?.trim()).toBe('Click to view quoted message');
    expect(quote.querySelector('img, strong, app-snapshot-avatar')).toBeNull();
    const button = host.querySelector<HTMLButtonElement>('button.msg-quote')!;
    expect(button).not.toBeNull();
    button.click();
    expect(targets).toEqual([{ kind: 'local', seq: 1 }]);
    expect(host.querySelector('.msg-bubble-text')?.textContent).toContain(
      'reply',
    );
    ref.destroy();
  });

  it('renders a bundle zero target as an error on the reply, without navigation or pending text', () => {
    const ref = mount(
      message({ kind: 'unavailable', seq: 0, status: 'NOT_FOUND' }),
    );
    const host = ref.location.nativeElement as HTMLElement;
    const targets: unknown[] = [];
    ref.instance.quoteJump.subscribe((target) => targets.push(target));
    const quote = host.querySelector<HTMLElement>('.msg-quote')!;
    expect(quote.textContent?.trim()).toBe('Message not found');
    expect(host.querySelector('button.msg-quote')).toBeNull();
    quote.click();
    expect(targets).toEqual([]);
    expect(host.querySelector('.msg-bubble-text')?.textContent).toContain(
      'reply',
    );
    ref.destroy();
  });

  it('renders a non-interactive preview when the quoted message was not forwarded', () => {
    const ref = mount(
      message({ kind: 'snapshot', author: 'Alice', body: 'original' }),
    );
    const host = ref.location.nativeElement as HTMLElement;

    expect(host.querySelector('.msg-quote')).not.toBeNull();
    expect(host.querySelector('button.msg-quote')).toBeNull();
    ref.destroy();
  });

  it('keeps an uncached quote in a separate clickable block before the message body', () => {
    const ref = mount(message({ kind: 'jumpable', seq: 1 }));
    const host = ref.location.nativeElement as HTMLElement;
    const bubble = host.querySelector<HTMLElement>('.msg-bubble')!;
    const quote = bubble.querySelector<HTMLElement>('.msg-quote')!;
    const body = bubble.querySelector<HTMLElement>('.msg-bubble-text')!;

    expect(quote.textContent?.trim()).toBe('Click to view quoted message');
    expect(body.textContent).toContain('reply');
    expect(quote.closest('app-msg-quote-block')?.nextElementSibling).toBe(body);
    expect(getComputedStyle(bubble).flexDirection).toBe('column');

    ref.destroy();
  });

  it('renders a Telegram-style two-line reply preview', () => {
    const ref = mount(
      message({ kind: 'jumpable', author: 'Alice', body: 'original', seq: 1 }),
    );
    const quote = (
      ref.location.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('.msg-quote')!;
    const author = quote.querySelector<HTMLElement>('strong')!;
    const preview = quote.querySelector<HTMLElement>('.msg-quote-copy > span')!;

    expect(getComputedStyle(quote).display).toBe('grid');
    expect(author.textContent).toBe('Alice');
    expect(getComputedStyle(author).fontSize).toBe(
      getComputedStyle(preview).fontSize,
    );
    expect(getComputedStyle(author).lineHeight).toBe(
      getComputedStyle(preview).lineHeight,
    );
    expect(getComputedStyle(author).whiteSpace).toBe('nowrap');
    expect(getComputedStyle(preview).whiteSpace).toBe('nowrap');

    ref.destroy();
  });

  it('uses the localized file-set label for a gallery reply target', () => {
    const ref = mount(
      message({
        kind: 'jumpable',
        author: 'Alice',
        body: '[File set · 2]',
        contentType: 'GALLERY',
        seq: 1,
      }),
    );
    const preview = (
      ref.location.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('.msg-quote-copy > span')!;

    expect(preview.textContent?.trim()).toBe('File set');
    ref.destroy();
  });

  it('renders a target thumbnail only when reply metadata provides one', () => {
    const ref = mount(
      message({
        kind: 'jumpable',
        seq: 1,
        author: 'Alice',
        body: 'Photo',
        contentType: 'IMAGE',
        image: 'data:image/png;base64,iVBORw0KGgo=',
        imageShape: 'thumbnail',
      }),
    );
    const quote = (
      ref.location.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('.msg-quote')!;

    expect(quote.classList.contains('msg-quote--visual')).toBe(true);
    expect(quote.querySelector('img.msg-quote-visual')).not.toBeNull();

    ref.destroy();
  });

  it('requests a reply thumbnail regardless of original image size', () => {
    const ref = mount(
      message({
        kind: 'jumpable',
        seq: 1,
        contentType: 'IMAGE',
        image: '/uploads/cas/aa/bb/photo.jpg',
        imageSize: 2048,
        imageShape: 'thumbnail',
      }),
    );
    const quote = (
      ref.location.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('.msg-quote')!;

    expect(quote.querySelector('.msg-quote-placeholder')).toBeNull();
    expect(quote.querySelector('img.msg-quote-visual')).not.toBeNull();

    ref.destroy();
  });
});
