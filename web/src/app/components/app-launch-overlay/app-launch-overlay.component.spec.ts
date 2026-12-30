import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { page } from 'vitest/browser';
import { AppLaunchOverlayComponent } from './app-launch-overlay.component';
import en from '../../i18n/en.json';
import { SessionStartupService } from '../../services/session-startup.service';

/** Chromium uses production styles: no mocked geometry or z-index. */
describe('launch overlay browser presentation', () => {
  let fixture: ComponentFixture<AppLaunchOverlayComponent>;
  let originalTheme: string | null;

  beforeEach(async () => {
    originalTheme = document.documentElement.getAttribute('data-theme');
    await TestBed.configureTestingModule({
      imports: [
        AppLaunchOverlayComponent,
        TranslocoTestingModule.forRoot({
          langs: {
            en: {
              common: {
                cancel: 'Cancel',
              },
              splash: {
                preparing: 'Preparing',
                session: 'Restoring session',
                config: 'Connecting to server…',
                threads: 'Loading conversations',
                failed: 'Startup failed',
                retry: 'Reload',
                tagline: 'Open messaging',
              },
              connection: {
                restoringIn: 'Retrying in {{s}}s',
                retry: 'Retry now',
              },
              auth: { databaseInit: en.auth.databaseInit },
            },
          },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
        }),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AppLaunchOverlayComponent);
    fixture.componentRef.setInput('mode', 'pending');
    fixture.componentRef.setInput('stage', 'preparing');
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    fixture.destroy();
    if (originalTheme === null)
      document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', originalTheme);
  });

  function element(selector: string): HTMLElement {
    return fixture.nativeElement.querySelector(selector) as HTMLElement;
  }

  function expectHitTarget(target: HTMLElement): void {
    const bounds = target.getBoundingClientRect();
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
    const hit = document.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
    expect(hit === target || target.contains(hit)).toBe(true);
  }

  it('offers cache recovery inline and replaces both choices with progress', async () => {
    const startup = TestBed.inject(SessionStartupService);
    const choice = startup.decideDatabase('permission', 'cache');
    fixture.detectChanges();
    const copy = en.auth.databaseInit;
    const content = element('.launch-recovery__content');
    const logo = element('.launch-brand-stage__logo').getBoundingClientRect();
    expect(logo.height).toBe(96);
    expect(logo.width).toBe(96);
    expect(content.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      logo.bottom,
    );
    expect(content.textContent).toContain(copy.permission);
    expect(content.textContent).toContain(copy.cache.impact);
    expect(element('.launch-overlay__footer')).toBeNull();
    expectHitTarget(element('.launch-recovery__confirm'));
    await page.getByRole('button', { name: copy.cache.action }).click();
    await expect(choice).resolves.toBe('rebuild');
    fixture.detectChanges();
    expect(element('button')).toBeNull();
    expect(content.textContent).toContain(copy.cache.progress);
    startup.finishDatabaseRecovery();
    fixture.detectChanges();
    expect(element('.launch-overlay__footer')).not.toBeNull();
  });

  it('warns about a full reset and lets users exit after a failed attempt', async () => {
    const startup = TestBed.inject(SessionStartupService);
    const copy = en.auth.databaseInit;
    const choice = startup.decideDatabase('version', 'frontend');
    fixture.detectChanges();
    const content = element('.launch-recovery__content');
    expect(content.textContent).toContain(copy.version);
    expect(content.textContent).toContain(copy.frontend.impact);
    const overlay = element('.launch-overlay');
    overlay.style.width = '280px';
    overlay.style.height = '240px';
    const surface = element('.launch-recovery');
    expect(surface.scrollWidth).toBe(surface.clientWidth);
    expect(surface.scrollHeight).toBeGreaterThan(surface.clientHeight);
    surface.scrollTop = surface.scrollHeight;
    expectHitTarget(element('.launch-recovery__confirm'));
    await page.getByRole('button', { name: copy.frontend.action }).click();
    await expect(choice).resolves.toBe('rebuild');
    fixture.detectChanges();
    expect(content.textContent).toContain(copy.frontend.progress);
    const retry = startup.decideDatabase('busy', 'frontend', true);
    fixture.detectChanges();
    expect(content.textContent).toContain(copy.frontend.failed);
    expect(content.textContent).toContain(copy.busy);
    expect(content.textContent).toContain(copy.retry);
    await page.getByRole('button', { name: copy.exit }).click();
    await expect(retry).resolves.toBe('exit');
    expect(startup.databaseRecovery()).toBeNull();
  });

  it('uses the actual dark-theme background, text, border and retry surface tokens and reveals brand intro with status', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    fixture.componentRef.setInput('failed', true);
    fixture.detectChanges();
    const overlay = getComputedStyle(element('.launch-overlay'));
    const button = getComputedStyle(element('button'));
    expect(overlay.backgroundColor).toBe('rgb(17, 22, 27)');
    expect(overlay.color).toBe('rgb(240, 241, 242)');
    expect(button.backgroundColor).toBe('rgb(32, 38, 44)');
    expect(button.borderTopColor).toBe('rgb(52, 58, 64)');
    expect(button.lineHeight).toBe('20px');
    expect(element('button').offsetHeight).toBe(40);
    fixture.componentRef.setInput('failed', false);
    fixture.componentRef.setInput('mode', 'brand-intro');
    fixture.componentRef.setInput('stage', 'threads');
    fixture.detectChanges();
    expect(
      element('.launch-brand-stage__logo-motion').classList.contains(
        'launch-brand-stage__logo-motion--lifted',
      ),
    ).toBe(true);
    expect(
      element('.launch-brand-stage__text').classList.contains(
        'launch-brand-stage__text--visible',
      ),
    ).toBe(true);
    expect(
      element('.launch-overlay__footer').classList.contains(
        'launch-overlay__footer--visible',
      ),
    ).toBe(true);
    expect(element('.launch-overlay__status').textContent).toContain(
      'Loading conversations',
    );
    expect(element('.launch-skeleton')).toBeNull();
  });

  it('offers a hit-testable reload action on failure, even after a ready state', async () => {
    const retry = vi.fn();
    fixture.componentInstance.retry.subscribe(retry);
    fixture.componentRef.setInput('mode', 'ready');
    fixture.componentRef.setInput('failed', true);
    fixture.detectChanges();
    expect(element('.launch-overlay__status').textContent).toContain(
      'Startup failed',
    );
    expectHitTarget(element('button'));
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    expect(retry).toHaveBeenCalledOnce();
    expect(element('.launch-overlay')).not.toBeNull();
  });

  it('retries session backoff from the launch surface without reloading or removing it', async () => {
    const startup = TestBed.inject(SessionStartupService);
    const retry = vi.fn();
    const reload = vi.fn();
    const release = startup.offerRetry(5000, retry);
    fixture.componentInstance.retry.subscribe(reload);
    fixture.componentInstance.retrySession.subscribe(() => startup.retryNow());
    fixture.componentRef.setInput('stage', 'session');
    fixture.componentRef.setInput('retryIn', startup.retryIn());
    fixture.detectChanges();
    expect(element('.launch-overlay__footer').textContent).toContain(
      'Retrying in 5s',
    );
    expectHitTarget(element('button'));
    await page.getByRole('button', { name: 'Retry now', exact: true }).click();
    expect(retry).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    release();
    fixture.componentRef.setInput('retryIn', startup.retryIn());
    fixture.detectChanges();
    expect(element('button')).toBeNull();
    expect(element('.launch-overlay')).not.toBeNull();
    fixture.componentRef.setInput('mode', 'ready');
    fixture.detectChanges();
    expect(
      element('.launch-overlay').classList.contains(
        'launch-overlay--dismissing',
      ),
    ).toBe(true);
    expect(getComputedStyle(element('.launch-overlay')).pointerEvents).toBe(
      'none',
    );
    await vi.waitFor(() => expect(element('.launch-overlay')).toBeNull());
  });

  it('reveals an inline blue cancel action after 1s in the config stage without shifting status text', async () => {
    vi.useFakeTimers();
    try {
      const cancelConfig = vi.fn();
      fixture.componentInstance.cancelConfig.subscribe(cancelConfig);
      fixture.componentRef.setInput('mode', 'brand-intro');
      fixture.componentRef.setInput('stage', 'config');
      fixture.detectChanges();

      const statusBefore = element('.launch-overlay__status').getBoundingClientRect();
      expect(element('.launch-overlay__cancel')).toBeNull();

      vi.advanceTimersByTime(999);
      fixture.detectChanges();
      expect(element('.launch-overlay__cancel')).toBeNull();

      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      const cancelBtn = element('.launch-overlay__cancel');
      expect(cancelBtn).not.toBeNull();
      expect(cancelBtn.offsetHeight).toBe(20);
      const statusAfter = element('.launch-overlay__status').getBoundingClientRect();
      expect(statusAfter.top).toBe(statusBefore.top);
      expect(statusAfter.left).toBe(statusBefore.left);
      cancelBtn.click();
      expect(cancelConfig).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
