import { signal } from '@angular/core';
import type { LayoutMode } from '../../services/layout.service';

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

/** One presentation owner: no layout reads or framework updates on animation frames.
 * Whether to slide or show the resting frame is decided when a transition starts.
 * A later layout change does not cancel that slide. Message-scroll motion is outside
 * this owner and still stops on resize, so a running slide releases the reflow freeze
 * when the mode changes and lets that cancellation through. */
export class CompactOverlayMotion {
  private mode?: LayoutMode;
  private target = false;
  private progress = 0;
  private frame?: number;
  private generation = 0;
  private readonly motionActive = signal(false);
  readonly animating = this.motionActive.asReadonly();
  private frozen = false;
  private disposed = false;
  /** Resting open state to apply if the mode leaves compact before the slide ends. */
  private restOpen?: boolean;

  constructor(
    private readonly paint: (progress: number, compact: boolean) => void,
    private readonly visible: (visible: boolean) => void,
    private readonly freeze: () => void,
    private readonly thaw: () => void,
    private readonly clock: OverlayFrameClock = browserClock,
  ) {}

  update(mode: LayoutMode, open: boolean, reducedMotion = false): void {
    if (this.disposed) return;
    const changedMode = this.mode !== mode;
    this.mode = mode;
    if (this.motionActive() && !reducedMotion && !changedMode) {
      this.restOpen = undefined;
      if (open === this.target) {
        this.paint(this.progress, true);
        return;
      }
      this.target = open;
      this.move(open ? 1 : 0);
      return;
    }
    if (this.motionActive() && changedMode && !reducedMotion) {
      this.release();
      this.restOpen = open;
      return;
    }
    if (changedMode || mode !== 'compact' || reducedMotion) {
      this.target = open;
      this.restOpen = undefined;
      this.cancel();
      this.progress = open ? 1 : 0;
      this.paint(this.progress, mode === 'compact');
      this.visible(mode === 'compact' && open);
      return;
    }
    if (open === this.target) {
      // A responsive template branch may have mounted new presentation elements
      // after the mode command. Repaint without restarting or completing motion.
      this.paint(this.progress, true);
      return;
    }
    this.target = open;
    this.move(open ? 1 : 0);
  }

  /** Extension point for dismissal/replacement: retract from the painted position,
   * then stop or let the caller present a successor. A newer command invalidates completion. */
  retractThen(onHidden?: () => void): void {
    if (this.disposed) return;
    this.target = false;
    if (this.mode !== 'compact') {
      this.cancel();
      onHidden?.();
      return;
    }
    this.move(0, onHidden);
  }

  destroy(): void {
    this.disposed = true;
    this.cancel();
  }

  private move(to: number, onHidden?: () => void): void {
    this.cancel();
    const from = this.progress;
    if (from === to) {
      this.paint(to, true);
      this.visible(to > 0);
      onHidden?.();
      return;
    }
    const generation = this.generation;
    const started = this.clock.now();
    // A reversal travels only the remaining distance, without resetting to an endpoint.
    const duration = (to === 1 ? 300 : 200) * Math.abs(to - from);
    this.motionActive.set(true);
    this.hold();
    this.visible(true);
    const tick: FrameRequestCallback = (now) => {
      if (generation !== this.generation || this.disposed) return;
      const time = Math.min(1, Math.max(0, (now - started) / duration));
      const eased =
        to === 1 ? bezier(time, 0.32, 0.72, 0, 1) : bezier(time, 0.4, 0, 1, 1);
      this.progress = from + (to - from) * eased;
      this.paint(this.progress, true);
      if (time < 1) {
        this.frame = this.clock.request(tick);
        return;
      }
      this.frame = undefined;
      this.motionActive.set(false);
      this.release();
      const restOpen = this.restOpen;
      this.restOpen = undefined;
      if (this.mode !== 'compact' && restOpen !== undefined) {
        this.target = restOpen;
        this.progress = restOpen ? 1 : 0;
        this.paint(this.progress, false);
        this.visible(false);
      } else {
        this.paint(this.progress, true);
        this.visible(to > 0);
      }
      onHidden?.();
    };
    this.frame = this.clock.request(tick);
  }

  private cancel(): void {
    this.generation++;
    if (this.frame !== undefined) this.clock.cancel(this.frame);
    this.frame = undefined;
    this.motionActive.set(false);
    this.restOpen = undefined;
    this.release();
  }

  private hold(): void {
    if (this.frozen) return;
    this.frozen = true;
    this.freeze();
  }

  private release(): void {
    if (!this.frozen) return;
    this.frozen = false;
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
