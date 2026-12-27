import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { GlobalDialogController } from '../../services/dialog-controller';
import { DialogRef } from '../../services/dialog-lifecycle';
import { LayoutService, type LayoutMode } from '../../services/layout.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { PageHeaderComponent } from '../page-header/page-header.component';
import { RootPopupComponent } from './root-popup.component';
import { provideTransloco } from '@jsverse/transloco';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';

@Component({ template: 'Profile' })
class Profile {
  static readonly presentation = { layout: 'adaptive', singleton: true };
  readonly ref = inject(DialogRef);
  requestBack() { this.ref.close(); }
}

@Component({
  imports: [PageHeaderComponent],
  template: `
    <app-page-header class="outer-header" title="Outer" [safeArea]="true" />
    <div style="position: absolute; inset: 0">
      <app-page-header class="overlay-header" title="Overlay" />
    </div>
  `,
})
class FullscreenWithHeaders {
  static readonly presentation = { layout: 'adaptive' };
  readonly ref = inject(DialogRef);
  requestBack() { this.ref.close(); }
}

@Component({ template: 'Confirm' })
class Confirm {
  static readonly presentation = { layout: 'modal' };
  readonly ref = inject(DialogRef);
  requestBack() { this.ref.close(); }
}

describe('dynamic page dialogs', () => {
  const mode = signal<LayoutMode>('compact');
  let fixtureRef: { nativeElement: HTMLElement } | undefined;
  const nextFrame = (): Promise<void> =>
    new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  const advance = async (ms: number) => {
    const root = fixtureRef?.nativeElement ?? document;
    for (const panel of root.querySelectorAll<HTMLElement>('.dialog-panel')) {
      for (const animation of panel.getAnimations()) {
        const current = typeof animation.currentTime === 'number' ? animation.currentTime : 0;
        const timing = animation.effect?.getComputedTiming();
        const duration = typeof timing?.duration === 'number' ? timing.duration : 0;
        if (current + ms >= duration) {
          animation.finish();
        } else {
          animation.pause();
          animation.currentTime = current + ms;
        }
      }
    }
    await nextFrame();
  };
  beforeEach(() => {
    mode.set('compact');
    fixtureRef = undefined;
    TestBed.configureTestingModule({ providers: [
      GlobalDialogController,
      provideTransloco({
        config: { availableLangs: ['en'], defaultLang: 'en' },
        loader: InlineTranslocoLoader,
      }),
      { provide: SessionLifecycleService, useValue: { capture: () => new AbortController() } },
      { provide: LayoutService, useValue: { mode, freezeReflow: vi.fn(), thawReflow: vi.fn() } },
    ] });
  });
  afterEach(() => vi.unstubAllGlobals());

  function setup() {
    const owner = TestBed.inject(GlobalDialogController);
    const fixture = TestBed.createComponent(RootPopupComponent);
    fixtureRef = fixture;
    fixture.detectChanges();
    const layer = (): HTMLElement => fixture.nativeElement.querySelector('app-dialog-shell');
    return { owner, fixture, layer };
  }

  it('keeps the shield and consumes Back until the last exit frame', async () => {
    const { owner, fixture, layer } = setup();
    const result = vi.fn();
    const ref = owner.openEntry({ component: Profile, onResult: result });
    fixture.detectChanges();
    expect(layer().dataset['surface']).toBe('fullscreen');
    expect(layer().querySelector<HTMLElement>('.dialog-panel')!.getAnimations()).toHaveLength(1);
    await advance(350);
    ref.close(true);
    expect(result).toHaveBeenCalledWith(true);
    expect(ref.signal.aborted).toBe(true);
    expect(owner.handleBack()).toBe(true);
    expect(layer().textContent).toContain('Profile');
    await advance(250);
    expect(layer()).toBeNull();
    expect(owner.handleBack()).toBe(false);
  });

  it('reverses an exiting singleton without reviving its closed business ref', async () => {
    const { owner, fixture, layer } = setup();
    const first = owner.openEntry({ component: Profile });
    fixture.detectChanges();
    const shell = layer();
    await advance(120);
    first.close();
    await advance(40);
    const next = owner.openEntry({ component: Profile });
    expect(next).not.toBe(first);
    expect(owner.openEntry({ component: Profile })).toBe(next);
    fixture.detectChanges();
    await advance(400);
    expect(layer()).toBe(shell);
    expect(owner.entries()).toHaveLength(1);
    owner.handleBack();
    expect(next.closed).toBe(true);
    await advance(250);
    expect(layer()).toBeNull();
  });

  it('snaps both ways on breakpoint changes and retains the same mounted content', () => {
    const { owner, fixture, layer } = setup();
    const ref = owner.openEntry({ component: Profile });
    fixture.detectChanges();
    const panel = layer().querySelector<HTMLElement>('.dialog-panel')!;
    mode.set('medium');
    fixture.detectChanges();
    expect(layer().dataset['surface']).toBe('modal');
    expect(panel.style.transform).toBe('none');
    mode.set('compact');
    fixture.detectChanges();
    expect(panel.style.transform).toBe('none');
    ref.close();
    mode.set('expanded');
    fixture.detectChanges();
    expect(layer()).toBeNull();
  });

  it('stacks independent modals and dismisses only the top on backdrop click', () => {
    const { owner, fixture, layer } = setup();
    const lower = owner.openEntry({ component: Confirm });
    const upper = owner.openEntry({ component: Confirm });
    fixture.detectChanges();
    expect(layer().inert).toBe(true);
    const top = fixture.nativeElement.querySelectorAll('app-dialog-shell')[1];
    expect(top.dataset.surface).toBe('modal');
    top.click();
    expect(upper.closed).toBe(true);
    expect(lower.closed).toBe(false);
    expect(layer().inert).toBe(false);
    owner.closeAllDialogs();
    expect(layer()).toBeNull();
  });

  it('applies top and bottom safe-area once on fullscreen dialogs without double-counting in modal mode', () => {
    const { owner, fixture, layer } = setup();
    const rootHost = fixture.nativeElement as HTMLElement;
    rootHost.style.setProperty('--soms-safe-top', '24px');
    rootHost.style.setProperty('--soms-safe-bottom', '16px');

    owner.openEntry({ component: FullscreenWithHeaders });
    fixture.detectChanges();

    const panel = layer().querySelector<HTMLElement>('.dialog-panel')!;
    const outerHeader = layer().querySelector<HTMLElement>(
      '.outer-header .page-header',
    )!;
    const overlayHeader = layer().querySelector<HTMLElement>(
      '.overlay-header .page-header',
    )!;

    // Even when a child passes [safeArea]="true", fullscreen shell zeroes inner --soms-safe-top
    // and supplies --page-header-safe-top, so both top-anchored headers get 56 + 24 = 80px once.
    expect(getComputedStyle(panel).paddingBottom).toBe('16px');
    expect(outerHeader.offsetHeight).toBe(80);
    expect(overlayHeader.offsetHeight).toBe(80);

    // Switching to modal removes fullscreen safe-area padding so centered cards stay exact.
    mode.set('medium');
    fixture.detectChanges();
    expect(getComputedStyle(panel).paddingBottom).toBe('0px');
    expect(overlayHeader.offsetHeight).toBe(56);

    owner.closeAllDialogs();
  });
});
