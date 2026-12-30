import {
  createComponent,
  EnvironmentInjector,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable } from 'rxjs';
import {
  provideTransloco,
  provideTranslocoTranspiler,
} from '@jsverse/transloco';
import { CspSafeIcuTranspiler } from '../../../i18n/csp-safe-icu.transpiler';
import { InlineTranslocoLoader } from '../../../i18n/transloco.loader';
import { ImageDownloadService } from '../../../services/image-download.service';
import { DialogService } from '../../../services/dialog.service';
import { LinkCardService } from '../../../services/link-card.service';
import { ExternalLinkService } from '../../../services/external-link.service';
import type { MessageEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { parseSourceMessage } from '../../message-thread/source-message';
import { TextRowComponent } from './text-row.component';

describe('TextRowComponent — inline link', () => {
  const url = 'https://example.com/article';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        provideTranslocoTranspiler(CspSafeIcuTranspiler),
        { provide: DialogService, useValue: {} },
        {
          provide: LinkCardService,
          useValue: {
            matchFirst: (text: string) => {
              const start = text.indexOf(url);
              return start < 0
                ? null
                : {
                    rule: { id: 1, hostname: 'example.com' },
                    url,
                    start,
                    end: start + url.length,
                  };
            },
          },
        },
        {
          provide: ExternalLinkService,
          useValue: {
            open: (url: string) =>
              window.open(url, '_blank', 'noopener,noreferrer'),
          },
        },
        {
          provide: ImageDownloadService,
          useValue: { thumbnailUrl: ({ src }: { src: string }) => src },
        },
      ],
    });
  });

  it('renders the URL as the only link affordance and opens it on click', () => {
    const ref = createComponent(TextRowComponent, {
      environmentInjector: TestBed.inject(EnvironmentInjector),
    });
    const binding = new AbortController();
    ref.setInput('tombs', new Observable<never>());
    ref.setInput('bindingSignal', binding.signal);
    ref.setInput(
      'entry',
      {
        kind: 'message',
        renderId: 'card-1',
        selections: signal(new Set<number>()),
        view: {
          isSelf: false,
          isShowHead: false,
          hasAvatarColumn: false,
          isGroupStart: false,
          groupPosition: 'single',
        },
        message: parseSourceMessage({
          seq: 7,
          originSeq: null,
          namespaceId: 0,
          publisherNamespaceId: 0,
          profileNamespaceId: 0,
          profileRev: 1,
          creator: { account: 'alice', namespaceId: 0 },
          contentType: 'PURE_TEXT',
          content: JSON.stringify({ text: `Read ${url} now` }),
          threadId: 5,
          createdAt: 1,
          updatedAt: 1,
          isDeleted: false,
          localState: 'READY',
        }),
      } satisfies MessageEntry,
    );
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    ref.changeDetectorRef.detectChanges();
    const host = ref.location.nativeElement as HTMLElement;
    const anchor = host.querySelector<HTMLAnchorElement>('a.msg-preview-url');

    expect(anchor?.textContent).toBe(url);
    expect(anchor?.getAttribute('href')).toBe(url);
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(host.querySelector('.msg-link-card')).toBeNull();
    expect(host.querySelector('.msg-link-open')).toBeNull();

    anchor!.click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
    ref.destroy();
  });
});
