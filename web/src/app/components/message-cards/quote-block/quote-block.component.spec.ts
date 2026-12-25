import { TranslocoTestingModule } from '@jsverse/transloco';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { expect, it, vi } from 'vitest';
import {
  MediaFileProgressService,
  type MediaFileProgress,
} from '../../../services/media-file-progress.service';
import { QuoteBlockComponent } from './quote-block.component';

it.each(['original', 'thumbnail'] as const)(
  'uses the authorized %s only after image quote readiness',
  (preview) => {
    const progress = new Subject<MediaFileProgress>();
    const observe = vi.fn(() => progress);
    TestBed.configureTestingModule({
      imports: [
        QuoteBlockComponent,
        TranslocoTestingModule.forRoot({
          langs: { en: {} },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
        }),
      ],
      providers: [{ provide: MediaFileProgressService, useValue: { observe } }],
    });
    const fixture = TestBed.createComponent(QuoteBlockComponent);
    const text = { kind: 'jumpable', seq: 42, author: 'Alice', body: 'Text' };
    fixture.componentRef.setInput('quote', text);
    fixture.detectChanges();
    expect(observe).not.toHaveBeenCalled();
    const jumped = vi.fn();
    fixture.componentInstance.quoteJump.subscribe(jumped);
    fixture.nativeElement.querySelector('button').click();
    expect(jumped).toHaveBeenCalledWith({ kind: 'local', seq: 42 });
    const src = `/uploads/msg-assets/aa/aa/${'a'.repeat(64)}?threadId=7&seq=42`;
    fixture.componentRef.setInput('quote', { ...text, image: src });
    fixture.detectChanges();
    expect(observe).toHaveBeenCalledExactlyOnceWith({ url: src });
    expect(fixture.nativeElement.querySelector('img')).toBeNull();
    progress.next({
      status: 'ready',
      preview,
      loaded: 10,
      total: 10,
      bytesPerSecond: null,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img').getAttribute('src')).toBe(
      preview === 'original'
        ? src
        : src.replace('/msg-assets/', '/thumbnails/'),
    );
    fixture.componentRef.setInput('quote', text);
    fixture.detectChanges();
    expect(progress.observed).toBe(false);
    expect(fixture.nativeElement.querySelector('img')).toBeNull();
  },
);
