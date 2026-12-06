import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  inject,
  input,
  viewChild,
} from '@angular/core';
import {
  cubeFace,
  cubeOrigin,
  InterruptibleMotion,
} from '../../lib/motion-utils';

/** Freeze both faces for each cube flip, then consume only the latest requested value. */
@Component({
  selector: 'app-flip-count',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[style.--flip-count-h]': 'roundedHeight() + "px"',
  },
  template: `<span #first class="face"></span><span #second class="face"></span
    ><span #measure class="measure" aria-hidden="true"></span>`,
  styles: `
    :host {
      position: relative;
      display: inline-block;
      height: var(--flip-count-h, 20px);
      line-height: var(--flip-count-h, 20px);
      perspective: 240px;
      font-variant-numeric: tabular-nums;
      overflow: visible;
      vertical-align: top;
    }
    .face {
      position: absolute;
      left: 0;
      top: 0;
      min-width: 100%;
      width: max-content;
      height: var(--flip-count-h, 20px);
      line-height: var(--flip-count-h, 20px);
      backface-visibility: hidden;
      transform-origin: center bottom;
      text-align: center;
      white-space: nowrap;
    }
    .measure {
      position: absolute;
      width: max-content;
      visibility: hidden;
      height: var(--flip-count-h, 20px);
      line-height: var(--flip-count-h, 20px);
      white-space: nowrap;
    }
  `,
})
export class FlipCountComponent {
  readonly value = input<number | string>(0);
  readonly animate = input(true);
  /** Integer pixel line height of the count slot (e.g. 20px in thread list, 18px in compact pills). */
  readonly height = input(20);
  protected readonly roundedHeight = computed(() => Math.round(this.height()));
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly first = viewChild.required<ElementRef<HTMLElement>>('first');
  private readonly second =
    viewChild.required<ElementRef<HTMLElement>>('second');
  private readonly measure =
    viewChild.required<ElementRef<HTMLElement>>('measure');
  private readonly incoming = new InterruptibleMotion();
  private readonly outgoing = new InterruptibleMotion();
  private readonly width = new InterruptibleMotion();
  private current?: string;
  private latest = '';
  private slot = 0;
  private busy = false;

  constructor() {
    afterRenderEffect(() => {
      this.latest = String(this.value());
      if (this.current === undefined || !this.animate()) this.reset();
      else this.advance();
    });
    inject(DestroyRef).onDestroy(() => {
      this.incoming.destroy();
      this.outgoing.destroy();
      this.width.destroy();
    });
  }

  private face(slot: number): HTMLElement {
    return (slot === 0 ? this.first() : this.second()).nativeElement;
  }

  private numericValue(text: string): number | null {
    if (text.endsWith('+')) {
      const base = Number(text.slice(0, -1));
      return Number.isFinite(base) ? base + 1 : null;
    }
    const num = Number(text);
    return text.trim() !== '' && Number.isFinite(num) ? num : null;
  }

  private resize(text: string, immediate: boolean): void {
    this.measure().nativeElement.textContent = text;
    const width = this.measure().nativeElement.offsetWidth;
    this.measure().nativeElement.textContent = '';
    this.width.retarget(
      this.host.nativeElement,
      { width: `${width}px` },
      { duration: immediate ? 0 : 0.24 },
    );
  }

  private reset(): void {
    this.incoming.cancel();
    this.outgoing.cancel();
    this.busy = false;
    this.current = this.latest;
    const active = this.face(this.slot);
    const inactive = this.face(1 - this.slot);
    active.textContent = this.current;
    active.style.opacity = '1';
    active.style.transform = 'none';
    active.style.transformOrigin = 'center bottom';
    active.setAttribute('aria-hidden', 'false');
    inactive.style.opacity = '0';
    inactive.style.transform = 'none';
    inactive.setAttribute('aria-hidden', 'true');
    this.resize(this.current, true);
  }

  private advance(): void {
    if (this.busy || this.current === this.latest) return;
    this.busy = true;
    const target = this.latest;
    const fromNum = this.numericValue(this.current ?? '');
    const toNum = this.numericValue(target);
    const angle =
      fromNum !== null && toNum !== null && toNum < fromNum ? -90 : 90;
    const heightPx = this.roundedHeight();
    const old = this.face(this.slot);
    const next = this.face(1 - this.slot);
    next.textContent = target;
    next.style.opacity = '0';
    next.style.transformOrigin = cubeOrigin(angle, 'in');
    old.style.transformOrigin = cubeOrigin(angle, 'out');
    next.style.transform = cubeFace(angle, 'in', heightPx);
    next.setAttribute('aria-hidden', 'false');
    old.setAttribute('aria-hidden', 'true');
    this.resize(target, false);
    this.outgoing.retarget(
      old,
      { opacity: '0', transform: cubeFace(angle, 'out', heightPx) },
      { duration: 0.24 },
    );
    this.incoming.retarget(
      next,
      { opacity: '1', transform: 'none' },
      {
        duration: 0.24,
        onComplete: () => {
          this.current = target;
          this.slot = 1 - this.slot;
          this.busy = false;
          this.advance();
        },
      },
    );
  }
}
