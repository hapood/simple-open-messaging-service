import { signal } from '@angular/core';

export interface OverlayFrameClock {
  now(): number;
  request(callback: FrameRequestCallback): number;
  cancel(handle: number): void;
}

const browserClock: OverlayFrameClock = {
  now: () => performance.now(),
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

interface Transition {
  to: number;
  frame?: number;
  onSettled?: () => void;
}

/** Interruptible unit-interval motion. Callers own layout and animation policy. */
export class OverlayMotion {
  private progress = 0;
  private active?: Transition;
  private disposed = false;
  private readonly motionActive = signal(false);
  readonly animating = this.motionActive.asReadonly();

  constructor(
    private readonly paint: (progress: number) => void,
    private readonly freeze: () => void,
    private readonly thaw: () => void,
    private readonly clock: OverlayFrameClock = browserClock,
  ) {}

  /** Each command replaces the previous completion, even for the same target. */
  update(open: boolean, animated: boolean, onSettled?: () => void): void {
    if (this.disposed) return;
    const to = open ? 1 : 0;
    const from = this.progress;
    if (!animated || from === to) {
      this.stop();
      this.progress = to;
      this.paint(to);
      onSettled?.();
      return;
    }
    if (this.active?.to === to) {
      this.active.onSettled = onSettled;
      this.paint(from);
      return;
    }

    // Keep a single freeze across reversals and travel only the remaining distance.
    const previous = this.active;
    if (previous?.frame !== undefined) this.clock.cancel(previous.frame);
    const transition: Transition = { to, onSettled };
    this.active = transition;
    const started = this.clock.now();
    const duration = (open ? 300 : 200) * Math.abs(to - from);
    const tick: FrameRequestCallback = (now) => {
      if (this.active !== transition) return;
      transition.frame = undefined;
      const time = Math.min(1, Math.max(0, (now - started) / duration));
      const eased = open
        ? bezier(time, 0.32, 0.72, 0, 1)
        : bezier(time, 0.4, 0, 1, 1);
      this.progress = time === 1 ? to : from + (to - from) * eased;
      this.paint(this.progress);
      if (this.active !== transition) return;
      if (time < 1) {
        transition.frame = this.clock.request(tick);
        return;
      }
      this.stop();
      transition.onSettled?.();
    };
    if (!previous) {
      // Newly created panels must start offscreen before the first RAF.
      this.paint(from);
      this.motionActive.set(true);
      this.freeze();
    }
    transition.frame = this.clock.request(tick);
  }

  destroy(): void {
    this.disposed = true;
    this.stop();
  }

  private stop(): void {
    const transition = this.active;
    if (!transition) return;
    this.active = undefined;
    if (transition.frame !== undefined) this.clock.cancel(transition.frame);
    this.motionActive.set(false);
    this.thaw();
  }
}

function bezier(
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
