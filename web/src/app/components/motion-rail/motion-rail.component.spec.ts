import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MotionRailComponent, MotionRailItem } from './motion-rail.component';

@Component({
  imports: [MotionRailComponent],
  template: `
    <ng-template #content let-value
      ><b>{{ value }}</b></ng-template
    >
    <app-motion-rail
      [items]="items()"
      [template]="content"
      [leading]="4"
      [gap]="4"
    />
  `,
})
class Host {
  readonly items = signal<readonly MotionRailItem<string>[]>([
    { key: 'a', width: 14, data: 'A' },
    { key: 'b', width: 14, data: 'B' },
  ]);
}

describe('MotionRailComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('removes missing views immediately while retaining survivors and animating positions', () => {
    let nextId = 0;
    const callbacks = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => {
      const id = ++nextId;
      callbacks.set(id, fn);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      callbacks.delete(id);
    });
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    const step = (ms: number) => {
      time += ms;
      const pending = [...callbacks.values()];
      callbacks.clear();
      pending.forEach((callback) => callback(time));
      fixture.detectChanges();
    };
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const rail = host.querySelector<HTMLElement>('app-motion-rail')!;
    const a = host.querySelector<HTMLElement>('[data-motion-key="a"]')!;
    const b = host.querySelector<HTMLElement>('[data-motion-key="b"]')!;
    expect(rail.offsetWidth).toBe(36);
    fixture.componentInstance.items.set([{ key: 'b', width: 14, data: 'B' }]);
    fixture.detectChanges();
    step(50);
    expect(Number.parseFloat(rail.style.width)).toBe(28);
    expect(b.style.transform).toBe('translateX(14px)');
    expect(host.querySelector('[data-motion-key="a"]')).toBeNull();
    expect(host.querySelector('[data-motion-key="b"]')).toBe(b);
    fixture.componentInstance.items.set([
      { key: 'a', width: 14, data: 'A2' },
      { key: 'b', width: 14, data: 'B' },
    ]);
    fixture.detectChanges();
    const newA = host.querySelector<HTMLElement>('[data-motion-key="a"]')!;
    expect(newA).not.toBe(a);
    expect(host.querySelector('[data-motion-key="b"]')).toBe(b);
    step(25);
    expect(Number.parseFloat(rail.style.width)).toBe(32);
    expect(b.style.transform).toBe('translateX(18px)');
    expect(newA.textContent).toContain('A2');
    fixture.componentInstance.items.set([]);
    fixture.detectChanges();
    step(300);
    expect(rail.offsetWidth).toBe(0);
    expect(host.querySelectorAll('.rail-item')).toHaveLength(0);
  });

  it('settles on reduced motion and cancels its RAF on destruction', () => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const matches = vi.spyOn(media, 'matches', 'get').mockReturnValue(false);
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    fixture.componentInstance.items.set([]);
    fixture.detectChanges();
    matches.mockReturnValue(true);
    media.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.rail-item')).toHaveLength(
      0,
    );
    fixture.destroy();
    expect(cancel).toHaveBeenCalled();
  });
});
