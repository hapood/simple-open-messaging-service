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
import { InterruptibleMotion } from '../../lib/motion-utils';

type Face = { kind: 'text'; text: string } | { kind: 'alternate' };

/** Input-only presentation. Finish frozen endpoints before consuming the latest
 * request; width and the projected status content remain independently live. */
@Component({
  selector: 'app-text-face',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span #first class="face text"></span>
    <span #second class="face text"></span>
    <span #alternate class="face alternate">
      <span #content class="alternate-content"><ng-content /></span>
    </span>
    <span class="measure-host" aria-hidden="true">
      <span #measure class="measure"></span>
    </span>
  `,
  styleUrl: './text-face.component.scss',
})
export class TextFaceComponent {
  readonly text = input('');
  readonly alternateActive = input(false);
  readonly identity = input<string | number>('');
  /** Optional owner-provided completion gate; the animation does not interpret sequences. */
  readonly reverseOnChange = input(true);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly first = viewChild.required<ElementRef<HTMLElement>>('first');
  private readonly second =
    viewChild.required<ElementRef<HTMLElement>>('second');
  private readonly alternate =
    viewChild.required<ElementRef<HTMLElement>>('alternate');
  private readonly content =
    viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly measure =
    viewChild.required<ElementRef<HTMLElement>>('measure');
  private readonly width = new InterruptibleMotion();
  private readonly outgoing = new InterruptibleMotion();
  private readonly incoming = new InterruptibleMotion();
  private observer?: ResizeObserver;
  private contentObserver?: MutationObserver;
  private current?: Face;
  private latest: Face = { kind: 'text', text: '' };
  private entity?: string | number;
  private currentTextSlot = 0;
  private alternateEntryText = '';
  private busy = false;
  private disposed = false;
  private targetWidth = -1;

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
        this.resize(reset);
        if (!this.observer) {
          this.observer = new ResizeObserver(() => this.resize(false));
          this.observer.observe(this.content().nativeElement);
          this.observer.observe(this.measure().nativeElement);
          // Truncated content can change intrinsically without changing its box.
          this.contentObserver = new MutationObserver(() => this.resize(false));
          this.contentObserver.observe(this.content().nativeElement, {
            childList: true,
            characterData: true,
            subtree: true,
          });
        }
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.disposed = true;
      this.observer?.disconnect();
      this.contentObserver?.disconnect();
      this.width.destroy();
      this.outgoing.destroy();
      this.incoming.destroy();
    });
  }

  private element(face: Face, slot = this.currentTextSlot): HTMLElement {
    return face.kind === 'alternate'
      ? this.alternate().nativeElement
      : (slot === 0 ? this.first() : this.second()).nativeElement;
  }

  private paint(element: HTMLElement, face: Face, visible: boolean): void {
    if (face.kind === 'text') {
      element.textContent = face.text;
      element.title = face.text;
    }
    element.style.opacity = visible ? '1' : '0';
    element.style.transform = 'none';
    element.style.pointerEvents = visible ? 'auto' : 'none';
    element.setAttribute('aria-hidden', String(!visible));
  }

  private reset(): void {
    this.outgoing.cancel();
    this.incoming.cancel();
    this.busy = false;
    for (const element of [this.first(), this.second()]) {
      this.paint(element.nativeElement, { kind: 'text', text: '' }, false);
    }
    this.paint(this.alternate().nativeElement, { kind: 'alternate' }, false);
    // The projected alternate is persistent: never replace its DOM when resetting.
    this.currentTextSlot = 0;
    this.alternateEntryText = this.text();
    this.current = this.latest;
    this.paint(this.element(this.current), this.current, true);
  }

  private advance(): void {
    if (this.disposed || this.busy || !this.current) return;
    const from = this.current;
    const to = this.latest;
    if (
      from.kind === to.kind &&
      (from.kind === 'alternate' ||
        (to.kind === 'text' && from.text === to.text))
    )
      return;
    this.busy = true;
    // Capture the visible text when entering the alternate, not live updates
    // beneath it. Direction belongs to these frozen endpoints, just like text.
    if (from.kind === 'text' && to.kind === 'alternate')
      this.alternateEntryText = from.text;
    const backwards =
      this.reverseOnChange() &&
      from.kind === 'alternate' &&
      to.kind === 'text' &&
      to.text !== this.alternateEntryText;
    const angle = backwards ? -90 : 90;
    const nextSlot =
      to.kind === 'text' ? 1 - this.currentTextSlot : this.currentTextSlot;
    const oldElement = this.element(from);
    const newElement = this.element(to, nextSlot);
    const fadeOnly =
      (from.kind === 'text' && !from.text.trim()) ||
      (to.kind === 'text' && !to.text.trim());
    this.paint(newElement, to, false);
    newElement.style.transform = fadeOnly ? 'none' : `rotateX(${-angle}deg)`;
    newElement.setAttribute('aria-hidden', 'false');
    oldElement.setAttribute('aria-hidden', 'true');
    oldElement.style.pointerEvents = 'none';
    newElement.style.pointerEvents = 'auto';
    this.outgoing.retarget(
      oldElement,
      {
        opacity: '0',
        transform: fadeOnly ? 'none' : `rotateX(${angle}deg)`,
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

  private alternateWidth(): number {
    const content = this.content().nativeElement;
    // Read the persistent projected DOM at intrinsic size, then restore its paint
    // constraints synchronously. Measuring its bounded box would feed the animated
    // host width back into its own target and prevent growth from an empty face.
    content.style.maxWidth = 'none';
    content.style.flexShrink = '0';
    try {
      return content.offsetWidth;
    } finally {
      content.style.removeProperty('max-width');
      content.style.removeProperty('flex-shrink');
    }
  }

  private resize(immediate: boolean): void {
    if (this.disposed) return;
    const measure = this.measure().nativeElement;
    measure.textContent = this.latest.kind === 'text' ? this.latest.text : '';
    const width =
      this.latest.kind === 'text' ? measure.offsetWidth : this.alternateWidth();
    if (!immediate && width === this.targetWidth) return;
    this.targetWidth = width;
    this.width.retarget(
      this.host.nativeElement,
      { width: `${width}px` },
      {
        duration: immediate ? 0 : 0.24,
      },
    );
  }
}
