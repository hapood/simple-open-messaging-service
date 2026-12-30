import { TestBed } from '@angular/core/testing';
import { FlipCountComponent } from './flip-count.component';

const frames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

describe('FlipCountComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('seeds without animation and updates the same face when disabled', () => {
    const fixture = TestBed.createComponent(FlipCountComponent);
    fixture.componentRef.setInput('animate', false);
    fixture.componentRef.setInput('value', 99);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const current = host.querySelector('.face[aria-hidden="false"]');
    fixture.componentRef.setInput('value', '99+');
    fixture.detectChanges();
    expect(host.querySelector('.face[aria-hidden="false"]')).toBe(current);
    expect(current?.textContent).toBe('99+');
    expect(host.getAnimations({ subtree: true })).toHaveLength(0);
    expect(host.offsetHeight).toBe(20);
  });

  it('uses the requested integer slot height', () => {
    const fixture = TestBed.createComponent(FlipCountComponent);
    fixture.componentRef.setInput('height', 18);
    fixture.componentRef.setInput('value', 3);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.style.getPropertyValue('--flip-count-h')).toBe('18px');
    expect(host.offsetHeight).toBe(18);
  });

  it('rolls an increasing count upward on the shared cube', async () => {
    const fixture = TestBed.createComponent(FlipCountComponent);
    fixture.componentRef.setInput('value', 1);
    fixture.detectChanges();
    fixture.componentRef.setInput('value', 2);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const outgoing = host.querySelector(
      '.face[aria-hidden="true"]',
    ) as HTMLElement;
    const incoming = host.querySelector(
      '.face[aria-hidden="false"]',
    ) as HTMLElement;
    expect(outgoing.style.transform).toContain('translateY(-20px)');
    expect(outgoing.style.transform).toContain('rotateX(90deg)');
    // The incoming face is driven to its resting transform by the motion
    // retarget; only its hinge origin is pinned before the animation.
    expect(incoming.style.transformOrigin).toBe('center top');
    host.getAnimations({ subtree: true }).forEach((animation) => animation.finish());
    await frames();
    expect(host.querySelector('.face[aria-hidden="false"]')?.textContent).toBe(
      '2',
    );
  });

  it('finishes frozen digit endpoints then consumes latest, synchronizing unclipped width', async () => {
    const fixture = TestBed.createComponent(FlipCountComponent);
    fixture.componentRef.setInput('value', 9);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    fixture.componentRef.setInput('value', 10);
    fixture.detectChanges();
    const running = host.getAnimations({ subtree: true });
    running.forEach((a) => a.pause());
    const widthTarget = host.getAnimations()[0].effect;
    fixture.componentRef.setInput('value', 999);
    fixture.detectChanges();
    fixture.componentRef.setInput('value', 0);
    fixture.detectChanges();
    expect(
      [...host.querySelectorAll('.face')].map((el) => el.textContent),
    ).toEqual(['9', '10']);
    expect(host.getAnimations()[0].effect).toBe(widthTarget);
    expect(running.every((a) => a.playState === 'paused')).toBe(true);
    running.forEach((a) => a.finish());
    await frames();
    expect(
      [...host.querySelectorAll('.face')].map((el) => el.textContent),
    ).toEqual(['0', '10']);
    expect(getComputedStyle(host).overflow).toBe('visible');
    host.getAnimations({ subtree: true }).forEach((a) => a.finish());
    await frames();
    expect(host.querySelector('.face[aria-hidden="false"]')?.textContent).toBe(
      '0',
    );
    expect(host.offsetHeight).toBe(20);
  });

  it('settles queued updates on reduced motion and cancels on destruction', () => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const matches = vi.spyOn(media, 'matches', 'get').mockReturnValue(false);
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const fixture = TestBed.createComponent(FlipCountComponent);
    fixture.detectChanges();
    fixture.componentRef.setInput('value', 1);
    fixture.detectChanges();
    fixture.componentRef.setInput('value', 2);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    matches.mockReturnValue(true);
    media.dispatchEvent(new Event('change'));
    expect(host.querySelector('.face[aria-hidden="false"]')?.textContent).toBe(
      '2',
    );
    expect(host.getAnimations({ subtree: true })).toHaveLength(0);
    matches.mockReturnValue(false);
    fixture.componentRef.setInput('value', 3);
    fixture.detectChanges();
    const running = host.getAnimations({ subtree: true });
    fixture.destroy();
    expect(running.every((a) => a.playState === 'idle')).toBe(true);
  });
});
