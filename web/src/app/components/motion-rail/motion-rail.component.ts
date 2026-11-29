import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  TemplateRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

export interface MotionRailItem<T> {
  readonly key: string;
  readonly width: number;
  readonly data: T;
}
interface RenderedItem<T> extends MotionRailItem<T> {
  x: number;
  opacity: number;
  targetX: number;
  present: boolean;
}
const approach = (value: number, target: number, distance: number) =>
  value +
  Math.sign(target - value) * Math.min(Math.abs(target - value), distance);

/** Input-only keyed presence. A single RAF advances horizontal geometry at a
 * constant speed and opacity independently. Exiting keys keep their view until
 * transparent; a returning key reverses that same view from its current state. */
@Component({
  selector: 'app-motion-rail',
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.width.px]': 'width()', '[style.height.px]': 'height()' },
  template: `
    @for (item of rendered(); track item.key) {
      <span
        class="rail-item"
        [attr.data-motion-key]="item.key"
        [style.width.px]="item.width"
        [style.height.px]="height()"
        [style.transform]="'translateX(' + item.x + 'px)'"
        [style.opacity]="item.opacity"
        [attr.aria-hidden]="!item.present"
      >
        <ng-container
          *ngTemplateOutlet="template(); context: { $implicit: item.data }"
        />
      </span>
    }
  `,
  styles: `
    :host {
      display: inline-block;
      position: relative;
      flex: 0 0 auto;
      overflow: visible;
    }
    .rail-item {
      position: absolute;
      left: 0;
      top: 0;
      display: flex;
      align-items: center;
    }
  `,
})
export class MotionRailComponent<T> {
  readonly items = input<readonly MotionRailItem<T>[]>([]);
  readonly template = input.required<TemplateRef<{ $implicit: T }>>();
  readonly gap = input(0);
  readonly leading = input(0);
  readonly trailing = input(0);
  readonly height = input(20);
  readonly speed = input(160);
  readonly rendered = signal<readonly RenderedItem<T>[]>([]);
  readonly width = signal(0);
  readonly occupied = output<boolean>();
  private targetWidth = 0;
  private initialized = false;
  private frame = 0;
  private lastTime = 0;
  private readonly preference = matchMedia('(prefers-reduced-motion: reduce)');

  constructor() {
    effect(() => this.occupied.emit(this.rendered().length > 0));
    effect(() => {
      const items = this.items();
      const gap = this.gap();
      const leading = this.leading();
      const trailing = this.trailing();
      untracked(() => {
        const previous = new Map(
          this.rendered().map((item) => [item.key, item]),
        );
        let x = leading;
        const next: RenderedItem<T>[] = items.map((item) => {
          const old = previous.get(item.key);
          previous.delete(item.key);
          const entry = {
            ...item,
            x: old?.x ?? x + (this.initialized ? 8 : 0),
            targetX: x,
            opacity: old?.opacity ?? (this.initialized ? 0 : 1),
            present: true,
          };
          x += item.width + gap;
          return entry;
        });
        for (const item of previous.values())
          next.push({ ...item, present: false });
        this.targetWidth = items.length ? x - gap + trailing : 0;
        this.rendered.set(next);
        if (!this.initialized || this.preference.matches) this.settle();
        else this.start();
        this.initialized = true;
      });
    });
    const changed = () => {
      if (this.preference.matches) this.settle();
    };
    this.preference.addEventListener('change', changed);
    inject(DestroyRef).onDestroy(() => {
      cancelAnimationFrame(this.frame);
      this.preference.removeEventListener('change', changed);
    });
  }

  private settle(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.width.set(this.targetWidth);
    this.rendered.update((items) =>
      items
        .filter((item) => item.present)
        .map((item) => ({ ...item, x: item.targetX, opacity: 1 })),
    );
  }

  private start(): void {
    if (this.frame) return;
    this.lastTime = performance.now();
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  private tick(time: number): void {
    this.frame = 0;
    const elapsed = Math.max(0, time - this.lastTime);
    const distance = (elapsed * this.speed()) / 1000;
    this.width.set(approach(this.width(), this.targetWidth, distance));
    this.rendered.update((items) =>
      items
        .map((item) => ({
          ...item,
          x: approach(item.x, item.targetX, distance),
          opacity: approach(item.opacity, item.present ? 1 : 0, elapsed / 180),
        }))
        .filter((item) => item.present || item.opacity > 0),
    );
    if (
      this.width() !== this.targetWidth ||
      this.rendered().some(
        (item) =>
          item.x !== item.targetX || item.opacity !== (item.present ? 1 : 0),
      )
    ) {
      this.lastTime = time;
      this.frame = requestAnimationFrame((next) => this.tick(next));
    }
  }
}
