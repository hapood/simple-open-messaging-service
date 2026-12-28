import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { MessageWindowStatusComponent } from './message-window-status.component';

describe('MessageWindowStatusComponent', () => {
  it('renders load-failed as a non-pill error status with an explicit retry button', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
      ],
    });

    const fixture = TestBed.createComponent(MessageWindowStatusComponent);
    fixture.componentRef.setInput('status', 'load-failed');
    const onRetry = vi.fn();
    const sub = fixture.componentInstance.retry.subscribe(onRetry);

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    const overlay = host.querySelector<HTMLElement>('.msg-load-failed-overlay');
    const icon = host.querySelector<SVGElement>('.msg-load-failed-icon');
    const title = host.querySelector<HTMLElement>('.msg-load-failed-title');
    const retryButton = host.querySelector<HTMLButtonElement>('.msg-load-retry');

    expect(overlay?.getAttribute('role')).toBe('status');
    expect(icon).not.toBeNull();
    expect(title?.textContent?.trim()).toBe("Couldn't load messages");
    expect(retryButton?.textContent?.trim()).toBe('Retry');
    expect(host.querySelector('.msg-load-retry-ring')).toBeNull();

    retryButton?.click();
    expect(onRetry).toHaveBeenCalledTimes(1);

    sub.unsubscribe();
    fixture.destroy();
  });
});
