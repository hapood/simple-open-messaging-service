import { TestBed } from '@angular/core/testing';
import { StickyDateOverlayComponent } from './sticky-date-overlay.component';

describe('StickyDateOverlayComponent', () => {
  it('reverses a real exit transition at its current opacity while replacing text immediately', async () => {
    const fixture = TestBed.createComponent(StickyDateOverlayComponent);
    fixture.detectChanges();
    const pill = fixture.nativeElement.querySelector('.sd-pill') as HTMLElement;
    // Flush each style target so Chromium creates actual CSS transitions.
    expect(getComputedStyle(pill).opacity).toBe('0');
    fixture.componentRef.setInput('label', 'Monday');
    fixture.detectChanges();
    getComputedStyle(pill).opacity;
    for (const animation of pill.getAnimations()) animation.finish();
    expect(getComputedStyle(pill).opacity).toBe('1');
    fixture.componentRef.setInput('label', null);
    fixture.detectChanges();
    getComputedStyle(pill).opacity;
    const exit = pill.getAnimations().find(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === 'opacity',
    );
    expect(exit).toBeDefined();
    exit!.pause();
    exit!.currentTime = 60;
    const midway = Number(getComputedStyle(pill).opacity);
    expect(midway).toBeGreaterThan(0);
    expect(midway).toBeLessThan(1);
    fixture.componentRef.setInput('label', 'Tuesday');
    fixture.detectChanges();
    expect(pill.textContent).toContain('Tuesday');
    expect(fixture.nativeElement.querySelector('.sd-pill')).toBe(pill);
    const reversed = Number(getComputedStyle(pill).opacity);
    expect(Math.abs(reversed - midway)).toBeLessThan(0.05);
    for (const animation of pill.getAnimations()) animation.finish();
    expect(getComputedStyle(pill).opacity).toBe('1');
    expect(getComputedStyle(pill).visibility).toBe('visible');
    fixture.destroy();
  });

  it('keeps one reversible shell and switches text without waiting for exit', () => {
    const fixture = TestBed.createComponent(StickyDateOverlayComponent);
    fixture.detectChanges();
    const pill = fixture.nativeElement.querySelector('.sd-pill') as HTMLElement;
    expect(pill.classList.contains('sd-pill--visible')).toBe(false);
    fixture.componentRef.setInput('label', 'Monday');
    fixture.detectChanges();
    expect(pill.textContent).toContain('Monday');
    fixture.componentRef.setInput('label', null);
    fixture.detectChanges();
    expect(pill.classList.contains('sd-pill--visible')).toBe(false);
    expect(pill.textContent).toContain('Monday');
    fixture.componentRef.setInput('label', 'Tuesday');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.sd-pill')).toBe(pill);
    expect(pill.classList.contains('sd-pill--visible')).toBe(true);
    expect(pill.textContent).toContain('Tuesday');
    fixture.destroy();
  });
});
