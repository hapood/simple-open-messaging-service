import { signal } from '@angular/core';

export interface OverlayMotionHost {
  element(): HTMLElement | undefined;
  /** Called synchronously on stationary states and animation edges, never per frame. */
  applyState?(progress: 0 | 1 | 'moving'): void;
}

interface ActiveSlide {
  to: 0 | 1;
  fromProgress: number;
  startedAt: number;
  duration: number;
  animation: Animation;
  generation: number;
  onSettled?: () => void;
}

export const OVERLAY_OPEN_DURATION_MS = 450;
export const OVERLAY_CLOSE_DURATION_MS = 360;
export const OVERLAY_SLIDE_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const OVERLAY_UNDERLAY_PARALLAX = 0.25;

function slideTransform(progress: number): string {
  return progress === 1
    ? 'none'
    : `translate3d(${(1 - progress) * 100}%, 0, 0)`;
}

function underlayTransform(progress: number): string {
  return progress === 0
    ? 'none'
    : `translate3d(${-progress * OVERLAY_UNDERLAY_PARALLAX * 100}%, 0, 0)`;
}

/** Sample rendered X progress from computed transform when available; fall back to curve evaluation. */
function sampleProgress(
  element: HTMLElement,
  slide: ActiveSlide,
  extractProgress: (tx: number, width: number) => number,
  noneProgress: number,
): number {
  const width = element.offsetWidth;
  if (width > 0) {
    const raw = getComputedStyle(element).transform;
    if (raw && raw !== 'none') {
      const parsed = parseMatrixTx(raw);
      if (parsed !== undefined) {
        return Math.min(1, Math.max(0, extractProgress(parsed, width)));
      }
    } else if (raw === 'none') {
      return noneProgress;
    }
  }
  const currentTime =
    typeof slide.animation.currentTime === 'number'
      ? slide.animation.currentTime
      : performance.now() - slide.startedAt;
  const t =
    slide.duration <= 0
      ? 1
      : Math.min(1, Math.max(0, currentTime / slide.duration));
  const eased = bezier(t, 0.32, 0.72, 0, 1);
  return slide.fromProgress + (slide.to - slide.fromProgress) * eased;
}

function parseMatrixTx(transform: string): number | undefined {
  const match3d = /^matrix3d\((.+)\)$/.exec(transform);
  if (match3d) {
    const values = match3d[1].split(',').map(Number);
    return values.length === 16 && Number.isFinite(values[12])
      ? values[12]
      : undefined;
  }
  const match2d = /^matrix\((.+)\)$/.exec(transform);
  if (match2d) {
    const values = match2d[1].split(',').map(Number);
    return values.length === 6 && Number.isFinite(values[4])
      ? values[4]
      : undefined;
  }
  return undefined;
}

/**
 * Compositor-driven interruptible horizontal slide motion via Web Animations API.
 * Keeps transform interpolation off the JS main thread while preserving exact
 * mid-flight reversal and synchronous snaps.
 */
export class OverlayMotion {
  private progress = 0;
  private active?: ActiveSlide;
  private generation = 0;
  private disposed = false;
  private readonly motionActive = signal(false);
  readonly animating = this.motionActive.asReadonly();

  constructor(private readonly host: OverlayMotionHost) {}

  currentProgress(): number {
    const element = this.host.element();
    return this.active && element
      ? sampleProgress(
          element,
          this.active,
          (tx, width) => 1 - tx / width,
          1,
        )
      : this.progress;
  }

  /** Each command replaces the previous completion, even for the same target. */
  update(open: boolean, animated: boolean, onSettled?: () => void): void {
    if (this.disposed) return;
    const to: 0 | 1 = open ? 1 : 0;
    const element = this.host.element();

    if (!animated || !element || typeof element.animate !== 'function') {
      this.stop(true);
      this.progress = to;
      if (element) element.style.transform = slideTransform(to);
      this.host.applyState?.(to);
      onSettled?.();
      return;
    }

    if (this.active?.to === to) {
      this.active.onSettled = onSettled;
      return;
    }

    const from = this.active
      ? sampleProgress(
          element,
          this.active,
          (tx, width) => 1 - tx / width,
          1,
        )
      : this.progress;

    if (from === to) {
      this.stop(true);
      this.progress = to;
      element.style.transform = slideTransform(to);
      this.host.applyState?.(to);
      onSettled?.();
      return;
    }

    // Travel only the remaining distance on reversal.
    this.cancelActiveAnimation();
    this.progress = from;

    const duration =
      (open ? OVERLAY_OPEN_DURATION_MS : OVERLAY_CLOSE_DURATION_MS) *
      Math.abs(to - from);
    const startKeyframe = `translate3d(${(1 - from) * 100}%, 0, 0)`;
    const endKeyframe = open
      ? 'translate3d(0%, 0, 0)'
      : 'translate3d(100%, 0, 0)';

    this.motionActive.set(true);
    this.host.applyState?.('moving');
    // Write resting target inline so WAAPI completion never flashes an obsolete base transform.
    element.style.transform = slideTransform(to);

    const generation = ++this.generation;
    const animation = element.animate(
      [{ transform: startKeyframe }, { transform: endKeyframe }],
      {
        duration,
        easing: OVERLAY_SLIDE_EASING,
      },
    );

    const slide: ActiveSlide = {
      to,
      fromProgress: from,
      startedAt: performance.now(),
      duration,
      animation,
      generation,
      onSettled,
    };
    this.active = slide;

    animation.onfinish = () => {
      if (
        this.disposed ||
        this.active !== slide ||
        generation !== this.generation
      )
        return;
      this.progress = to;
      element.style.transform = slideTransform(to);
      this.stop(false);
      this.host.applyState?.(to);
      slide.onSettled?.();
    };
  }

  /** Hold the rendered position while a replacement prepares its first frame. */
  interrupt(): void {
    const element = this.host.element();
    if (!element || !this.active) return;
    this.progress = sampleProgress(
      element,
      this.active,
      (tx, width) => 1 - tx / width,
      1,
    );
    this.stop(true);
    element.style.transform = slideTransform(this.progress);
  }

  destroy(): void {
    this.disposed = true;
    this.stop(true);
  }

  private cancelActiveAnimation(): void {
    this.generation++;
    const slide = this.active;
    if (!slide) return;
    slide.animation.onfinish = null;
    slide.animation.cancel();
  }

  private stop(cancelAnimation: boolean): void {
    const slide = this.active;
    if (!slide) return;
    if (cancelAnimation) this.cancelActiveAnimation();
    this.active = undefined;
    this.motionActive.set(false);
  }
}

/**
 * Synchronized -25% underlay parallax motion paired with the covering OverlayMotion curve.
 * Shifts an occluded lower layer from 0% to -25% when covered and back to 0% when uncovered.
 */
export class UnderlayMotion {
  private progress = 0;
  private active?: ActiveSlide;
  private generation = 0;
  private disposed = false;
  private readonly motionActive = signal(false);
  readonly animating = this.motionActive.asReadonly();

  constructor(private readonly host: OverlayMotionHost) {}

  update(
    covered: boolean,
    animated: boolean,
    durationOverrideMs?: number,
    onSettled?: () => void,
  ): void {
    if (this.disposed) return;
    const to: 0 | 1 = covered ? 1 : 0;
    const element = this.host.element();

    if (!animated || !element || typeof element.animate !== 'function') {
      this.stop(true);
      this.progress = to;
      if (element) element.style.transform = underlayTransform(to);
      this.host.applyState?.(to);
      onSettled?.();
      return;
    }

    if (this.active?.to === to) {
      this.active.onSettled = onSettled;
      return;
    }

    const from = this.active
      ? sampleProgress(
          element,
          this.active,
          (tx, width) =>
            width * OVERLAY_UNDERLAY_PARALLAX > 0
              ? -tx / (width * OVERLAY_UNDERLAY_PARALLAX)
              : 0,
          0,
        )
      : this.progress;

    if (from === to) {
      this.stop(true);
      this.progress = to;
      element.style.transform = underlayTransform(to);
      this.host.applyState?.(to);
      onSettled?.();
      return;
    }

    this.cancelActiveAnimation();
    this.progress = from;

    const duration =
      durationOverrideMs ??
      (covered ? OVERLAY_OPEN_DURATION_MS : OVERLAY_CLOSE_DURATION_MS) *
        Math.abs(to - from);
    const startKeyframe = `translate3d(${-from * OVERLAY_UNDERLAY_PARALLAX * 100}%, 0, 0)`;
    const endKeyframe = covered
      ? `translate3d(${-OVERLAY_UNDERLAY_PARALLAX * 100}%, 0, 0)`
      : 'translate3d(0%, 0, 0)';

    this.motionActive.set(true);
    this.host.applyState?.('moving');
    element.style.transform = underlayTransform(to);

    const generation = ++this.generation;
    const animation = element.animate(
      [{ transform: startKeyframe }, { transform: endKeyframe }],
      {
        duration,
        easing: OVERLAY_SLIDE_EASING,
      },
    );

    const slide: ActiveSlide = {
      to,
      fromProgress: from,
      startedAt: performance.now(),
      duration,
      animation,
      generation,
      onSettled,
    };
    this.active = slide;

    animation.onfinish = () => {
      if (
        this.disposed ||
        this.active !== slide ||
        generation !== this.generation
      )
        return;
      this.progress = to;
      element.style.transform = underlayTransform(to);
      this.stop(false);
      this.host.applyState?.(to);
      slide.onSettled?.();
    };
  }

  interrupt(): void {
    const element = this.host.element();
    if (!element || !this.active) return;
    this.progress = sampleProgress(
      element,
      this.active,
      (tx, width) =>
        width * OVERLAY_UNDERLAY_PARALLAX > 0
          ? -tx / (width * OVERLAY_UNDERLAY_PARALLAX)
          : 0,
      0,
    );
    this.stop(true);
    element.style.transform = underlayTransform(this.progress);
  }

  destroy(): void {
    this.disposed = true;
    this.stop(true);
  }

  private cancelActiveAnimation(): void {
    this.generation++;
    const slide = this.active;
    if (!slide) return;
    slide.animation.onfinish = null;
    slide.animation.cancel();
  }

  private stop(cancelAnimation: boolean): void {
    const slide = this.active;
    if (!slide) return;
    if (cancelAnimation) this.cancelActiveAnimation();
    this.active = undefined;
    this.motionActive.set(false);
  }
}

export function bezier(
  t: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  if (t === 0 || t === 1) return t;
  const sample = (s: number, a: number, b: number) =>
    3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 16; i++) {
    const middle = (low + high) / 2;
    if (sample(middle, x1, x2) < t) low = middle;
    else high = middle;
  }
  return sample((low + high) / 2, y1, y2);
}
