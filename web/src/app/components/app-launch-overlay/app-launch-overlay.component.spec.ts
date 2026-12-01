import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { page } from 'vitest/browser';
import { firstValueFrom } from 'rxjs';
import { AppLaunchOverlayComponent } from './app-launch-overlay.component';
import { DatabaseInitDialogComponent } from '../database-init-dialog/database-init-dialog.component';
import { SessionStartupService } from '../../services/session-startup.service';

/** Chromium uses production styles and CDK portals: no mocked geometry or z-index. */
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
              splash: {
                preparing: 'Preparing',
                session: 'Restoring session',
                failed: 'Startup failed',
                retry: 'Reload',
                tagline: 'Open messaging',
              },
              connection: {
                restoringIn: 'Retrying in {{s}}s',
                retry: 'Retry now',
              },
              auth: {
                databaseInit: {
                  title: 'Database recovery',
                  permission: 'Storage is unavailable',
                  exit: 'Exit',
                  rebuild: 'Rebuild',
                },
              },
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
    TestBed.inject(MatDialog).closeAll();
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

  it('keeps the real database recovery dialog clickable above the opaque launch gate', async () => {
    const startup = TestBed.inject(SessionStartupService);
    const restore = startup.run(async () => {
      expect(await startup.decideDatabase('permission')).toBe('rebuild');
    });
    const ref = TestBed.inject(MatDialog).open(DatabaseInitDialogComponent, {
      data: startup.databaseFailure(),
      disableClose: true,
      enterAnimationDuration: 0,
      exitAnimationDuration: 0,
    });
    const closed = firstValueFrom(ref.afterClosed());
    await fixture.whenStable();
    const rebuild = document.querySelector<HTMLElement>(
      'app-database-init-dialog button[mat-flat-button]',
    )!;
    expectHitTarget(rebuild);
    expect(
      document.elementFromPoint(2, 2)?.closest('.cdk-overlay-backdrop'),
    ).not.toBeNull();
    expect(
      getComputedStyle(element('.launch-overlay')).backgroundColor,
    ).not.toBe('rgba(0, 0, 0, 0)');
    expect(startup.restoring()).toBe(true);
    expect(startup.launchMode()).toBe('pending');
    await page.getByRole('button', { name: 'Rebuild', exact: true }).click();
    startup.answerDatabase(await closed);
    await restore;
    // Choosing recovery is not permission to expose the business interface.
    expect(startup.launchMode()).toBe('pending');
    expect(element('.launch-overlay')).not.toBeNull();
  });

  it('uses the actual dark-theme background, text, border and retry surface tokens', async () => {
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
    expect(element('button').offsetHeight).toBe(36);
    fixture.componentRef.setInput('mode', 'skeleton');
    fixture.detectChanges();
    expect(getComputedStyle(element('.sk-bar')).backgroundColor).toBe(
      'rgb(52, 58, 64)',
    );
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
    expect(element('.launch-overlay')).toBeNull();
  });
});
