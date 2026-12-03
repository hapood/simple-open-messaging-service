import { TranslocoTestingModule } from '@jsverse/transloco';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { ImageDownloadService } from '../../../services/image-download.service';
import { QuoteBlockComponent } from './quote-block.component';

describe('QuoteBlockComponent', () => {
  it('resolves image downloads only for image quotes and preserves jump output', () => {
    const thumbnailUrl = vi.fn(() => 'data:image/png;base64,AA==');
    const factory = vi.fn(() => ({ thumbnailUrl }));
    TestBed.configureTestingModule({
      imports: [
        QuoteBlockComponent,
        TranslocoTestingModule.forRoot({
          langs: { en: {} },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
        }),
      ],
      providers: [{ provide: ImageDownloadService, useFactory: factory }],
    });
    const fixture = TestBed.createComponent(QuoteBlockComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    expect(component.thumbnail()).toBe('');
    fixture.componentRef.setInput('quote', {
      kind: 'jumpable',
      seq: 42,
      author: 'Alice',
      body: 'Sent text',
    });
    fixture.detectChanges();
    expect(component.thumbnail()).toBe('');
    expect(factory).not.toHaveBeenCalled();
    const jumped = vi.fn();
    component.quoteJump.subscribe(jumped);
    fixture.nativeElement.querySelector('button').click();
    expect(jumped).toHaveBeenCalledWith({ kind: 'local', seq: 42 });
    fixture.componentRef.setInput('quote', {
      kind: 'jumpable',
      seq: 42,
      body: 'Image',
      image: '/uploads/msg-assets/photo.png',
    });
    fixture.detectChanges();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(thumbnailUrl).toHaveBeenCalledWith({
      src: '/uploads/msg-assets/photo.png',
    });
    expect(fixture.nativeElement.querySelector('img').getAttribute('src')).toBe(
      'data:image/png;base64,AA==',
    );
    fixture.componentRef.setInput('quote', {
      kind: 'jumpable',
      seq: 42,
      body: 'Text again',
    });
    fixture.detectChanges();
    expect(component.thumbnail()).toBe('');
    expect(fixture.nativeElement.querySelector('img')).toBeNull();
    expect(thumbnailUrl).toHaveBeenCalledTimes(1);
  });
});
