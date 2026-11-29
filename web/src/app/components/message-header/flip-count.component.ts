import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { InterruptibleMotion } from '../../lib/motion-utils';

/** Freeze both faces for each flip, then consume only the latest requested value. */
@Component({
  selector: 'app-flip-count',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span #first class="face"></span><span #second class="face"></span
    ><span #measure class="measure" aria-hidden="true"></span>`,
  styles: `
    :host {
      position: relative;
      display: inline-block;
      height: 20px;
      line-height: 20px;
      perspective: 160px;
      font-variant-numeric: tabular-nums;
      overflow: visible;
      vertical-align: top;
    }
    .face {
      position: absolute;
      left: 0;
      top: 0;
      width: max-content;
      height: 20px;
      line-height: 20px;
      backface-visibility: hidden;
      transform-origin: center;
      white-space: nowrap;
    }
    .measure {
      position: absolute;
      width: max-content;
      visibility: hidden;
      height: 20px;
      line-height: 20px;
      white-space: nowrap;
    }
  `,
})
export class FlipCountComponent {
  readonly value = input<number | string>(0);
  readonly animate = input(true);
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

  private resize(text: string, immediate: boolean): void {
    this.measure().nativeElement.textContent = text;
    const width = this.measure().nativeElement.offsetWidth;
    this.measure().nativeElement.textContent = '';
    this.width.retarget(
      this.host.nativeElement,
      { width: `${width}px` },
      { duration: immediate ? 0 : 0.22 },
    );
  }

  private reset(): void {
    this.incoming.cancel();
    this.outgoing.cancel();
    this.busy = false;
    this.current = this.latest;
    this.face(this.slot).textContent = this.current;
    this.face(this.slot).style.cssText = 'opacity: 1; transform: none';
    this.face(this.slot).setAttribute('aria-hidden', 'false');
    this.face(1 - this.slot).style.opacity = '0';
    this.face(1 - this.slot).setAttribute('aria-hidden', 'true');
    this.resize(this.current, true);
  }

  private advance(): void {
    if (this.busy || this.current === this.latest) return;
    this.busy = true;
    const target = this.latest;
    const old = this.face(this.slot);
    const next = this.face(1 - this.slot);
    next.textContent = target;
    next.style.cssText = 'opacity: 0; transform: rotateX(-90deg)';
    next.setAttribute('aria-hidden', 'false');
    old.setAttribute('aria-hidden', 'true');
    this.resize(target, false);
    this.outgoing.retarget(
      old,
      { opacity: '0', transform: 'rotateX(90deg)' },
      { duration: 0.22 },
    );
    this.incoming.retarget(
      next,
      { opacity: '1', transform: 'none' },
      {
        duration: 0.22,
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
