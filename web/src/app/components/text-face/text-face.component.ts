import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  untracked,
  viewChild,
} from '@angular/core';
import {
  cubeFace,
  cubeOrigin,
  InterruptibleMotion,
} from '../../lib/motion-utils';

type Face = { kind: 'text'; text: string } | { kind: 'alternate' };

/**
 * Input-only flip transition between plain text and projected alternate content.
 * Fills the available host width naturally; no JS width measurement or width animation.
 */
@Component({
  selector: 'app-text-face',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span #first class="face text"></span>
    <span #second class="face text"></span>
    <span #alternate class="face alternate">
      <span class="alternate-content"><ng-content /></span>
    </span>
  `,
  styleUrl: './text-face.component.scss',
})
export class TextFaceComponent {
  readonly text = input('');
  readonly alternateActive = input(false);
  readonly identity = input<string | number>('');
  private readonly first = viewChild.required<ElementRef<HTMLElement>>('first');
  private readonly second =
    viewChild.required<ElementRef<HTMLElement>>('second');
  private readonly alternate =
    viewChild.required<ElementRef<HTMLElement>>('alternate');
  private readonly outgoing = new InterruptibleMotion();
  private readonly incoming = new InterruptibleMotion();
  private current?: Face;
  private latest: Face = { kind: 'text', text: '' };
  private entity?: string | number;
  private currentTextSlot = 0;
  private busy = false;
  private disposed = false;

  constructor() {
    afterRenderEffect(() => {
      const text = this.text();
      const alternate = this.alternateActive();
      const identity = this.identity();
      untracked(() => {
        this.latest = alternate
          ? { kind: 'alternate' }
          : { kind: 'text', text };
        const reset = !this.current || identity !== this.entity;
        this.entity = identity;
        if (reset) this.reset();
        else this.advance();
      });
    });

    inject(DestroyRef).onDestroy(() => {
      this.disposed = true;
      this.outgoing.cancel();
      this.incoming.cancel();
    });
  }

  private same(a: Face | undefined, b: Face): boolean {
    if (!a || a.kind !== b.kind) return false;
    return a.kind === 'alternate' || (b.kind === 'text' && a.text === b.text);
  }

  private element(face: Face, slot = this.currentTextSlot): HTMLElement {
    if (face.kind === 'alternate') return this.alternate().nativeElement;
    return (slot === 0 ? this.first() : this.second()).nativeElement;
  }

  private paint(element: HTMLElement, face: Face, active: boolean): void {
    if (face.kind === 'text') element.textContent = face.text;
    element.style.opacity = active ? '1' : '0';
    element.style.transform = 'none';
    element.style.pointerEvents = active ? 'auto' : 'none';
    element.setAttribute('aria-hidden', active ? 'false' : 'true');
  }

  private reset(): void {
    this.outgoing.cancel();
    this.incoming.cancel();
    this.busy = false;
    this.current = this.latest;
    this.currentTextSlot = 0;
    const active = this.element(this.latest, 0);
    for (const el of [
      this.first().nativeElement,
      this.second().nativeElement,
      this.alternate().nativeElement,
    ]) {
      this.paint(el, el === active ? this.latest : { kind: 'alternate' }, el === active);
    }
  }

  private advance(): void {
    if (this.disposed || this.busy || this.same(this.current, this.latest))
      return;
    const from = this.current!;
    const to = this.latest;
    this.busy = true;
    // Freeze this transition's endpoints. Updates replace latest and are
    // consumed by advance() only after the current forward flip completes.
    const angle = 90;
    const nextSlot =
      to.kind === 'text' ? 1 - this.currentTextSlot : this.currentTextSlot;
    const oldElement = this.element(from);
    const newElement = this.element(to, nextSlot);
    const fadeOnly =
      (from.kind === 'text' && !from.text.trim()) ||
      (to.kind === 'text' && !to.text.trim());
    this.paint(newElement, to, false);
    const entering = fadeOnly ? 'none' : cubeFace(angle, 'in');
    const leaving = fadeOnly ? 'none' : cubeFace(angle, 'out');
    newElement.style.transformOrigin = cubeOrigin(angle, 'in');
    oldElement.style.transformOrigin = cubeOrigin(angle, 'out');
    newElement.style.transform = entering;
    newElement.setAttribute('aria-hidden', 'false');
    oldElement.setAttribute('aria-hidden', 'true');
    oldElement.style.pointerEvents = 'none';
    newElement.style.pointerEvents = 'auto';
    this.outgoing.retarget(
      oldElement,
      {
        opacity: '0',
        transform: leaving,
      },
      { duration: 0.24 },
    );
    this.incoming.retarget(
      newElement,
      { opacity: '1', transform: 'none' },
      {
        duration: 0.24,
        onComplete: () => {
          this.current = to;
          this.currentTextSlot = nextSlot;
          this.busy = false;
          this.advance();
        },
      },
    );
  }
}
