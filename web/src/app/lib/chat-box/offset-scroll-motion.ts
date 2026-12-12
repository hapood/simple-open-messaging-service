/** TODO: Replace the legacy absolute-target contract with relative motion.
 * Track motion kind explicitly: target travel or overscroll recovery. Recovery
 * rechecks current overscroll before every frame's integration. If geometry has
 * already removed the need for recovery, stop immediately without applying stale
 * velocity/distance or firing target-navigation completion. Target travel must
 * not stop merely because overscroll becomes zero. Both modes use one player;
 * stopping recovery invalidates its pending frame without changing DOM position.
 * Keep signed velocity and signed remaining displacement as motion state. Current
 * velocity direction may differ from target direction while braking a reversal.
 * Each frame computes a displacement, applies it to current scroll/overscroll,
 * and subtracts only that animation displacement from the remaining distance.
 * DOM-anchor compensation, trimming and composer-height changes must not alter
 * velocity, remaining distance or the frame clock. Remove targetOffset/rebase
 * rather than keeping a compatibility target mirror.
 * Preserve acceleration/deceleration, live boundary safety, reduced-motion snap,
 * cancellation generations and protection against reentrant callbacks. RAF/time
 * bookkeeping is execution state, not a retained absolute geometry target.
 * True boundary arrival and invisible-travel skipping must explicitly account for
 * animation progress; neither may be confused with DOM-coordinate compensation.
 * This implementation below is still legacy and is not the new kernel player.
 */
export interface OffsetScrollMotionOptions {
  /** Read the continuous visual coordinate, not a rounded or clamped DOM value. */
  getOffset: () => number;
  /** Current legal visual range, refreshed on every animation frame. */
  getBounds: () => { min: number; max: number };
  /** Publish a continuous coordinate; mapping it to scroll/transform is caller-owned. */
  setOffset: (offset: number) => void;
  /** Called on arrival or snap unless its setter cancels or starts another trip. */
  onFinish?: () => void;
}

const MAX_SPEED = 2800; // px/s
const ACCELERATION = 9000; // px/s^2
const DECELERATION = 5500; // px/s^2
const MAX_DT_SECONDS = 0.05;

/**
 * Signed acceleration/cruise/deceleration with live boundary braking.
 * Retargeting preserves velocity. Shrinking boundary space increases braking.
 * The caller owns reduced-motion policy (use snap) and coordinate mapping.
 * Callbacks must read/write finite, continuous offsets without clamping them.
 */
export class OffsetScrollMotion {
  private rafId: number | null = null;
  private running = false;
  private velocity = 0;
  private target: number | null = null;
  private lastTimeMs = 0;
  private generation = 0;

  constructor(private readonly options: OffsetScrollMotionOptions) {}

  get isRunning(): boolean {
    return this.running;
  }

  /** Signed pixels per second. */
  get currentVelocity(): number {
    return this.velocity;
  }

  /** Last requested destination, retained after arrival/snap; null after cancel. */
  get targetOffset(): number | null {
    return this.target;
  }

  /** Start or retarget without changing position, velocity or the active clock. */
  setTarget(offset: number): void {
    this.requireFinite(offset);
    this.target = offset;
    if (this.running) return;
    // Starting from rest takes ownership from any completion still publishing.
    this.generation++;
    this.running = true;
    this.lastTimeMs = performance.now();
    this.schedule();
  }

  /** Stop/reset silently without changing the caller's position. */
  cancel(): void {
    this.stop();
    this.target = null;
  }

  /** Immediate completion, suitable for reduced motion. */
  snap(offset: number): void {
    this.requireFinite(offset);
    this.stop();
    this.target = offset;
    const generation = this.generation;
    this.options.setOffset(offset);
    if (generation === this.generation) this.options.onFinish?.();
  }

  /**
   * Shift the destination by delta after the caller has shifted its current
   * coordinate by the same delta (for example, after prepending content).
   * Does not write an offset, alter velocity, restart time or fire onFinish.
   * Call synchronously with the caller's rebase, before the next animation frame.
   */
  rebase(delta: number): void {
    this.requireFinite(delta);
    if (this.target === null) return;
    const target = this.target + delta;
    this.requireFinite(target);
    this.target = target;
  }

  private requireFinite(offset: number): void {
    if (!Number.isFinite(offset)) {
      throw new RangeError('OffsetScrollMotion requires finite offsets');
    }
  }

  private stop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.running = false;
    this.velocity = 0;
    this.lastTimeMs = 0;
    this.generation++;
  }

  private schedule(): void {
    const generation = this.generation;
    this.rafId = requestAnimationFrame((nowMs) => {
      if (generation !== this.generation) return;
      this.rafId = null;
      this.step(nowMs);
    });
  }

  private step(nowMs: number): void {
    if (!this.running || this.target === null) return;
    // A duplicate, backwards or invalid timestamp must not manufacture motion.
    if (!Number.isFinite(nowMs) || nowMs <= this.lastTimeMs) {
      this.schedule();
      return;
    }
    const dt = Math.min((nowMs - this.lastTimeMs) / 1000, MAX_DT_SECONDS);
    this.lastTimeMs = nowMs;
    const readGeneration = this.generation;
    const current = this.options.getOffset();
    // A getter can cancel or replace this trip, even while returning stale data.
    if (readGeneration !== this.generation) return;
    if (!Number.isFinite(current)) {
      this.cancel();
      return;
    }
    const { min, max } = this.options.getBounds();
    if (readGeneration !== this.generation) return;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
      this.cancel();
      return;
    }
    // Outside the range, the nearest edge is the recovery destination. Do not
    // clamp the starting coordinate: that would visibly snap overscroll away.
    const target = current < min ? min : current > max ? max :
      Math.max(min, Math.min(this.target, max));
    const boundary = current < min ? min : current > max ? max :
      this.velocity > 0 ? max : this.velocity < 0 ? min : target;
    const distanceToBoundary = boundary - current;
    const approachingBoundary = this.velocity !== 0 &&
      Math.sign(distanceToBoundary) === Math.sign(this.velocity);
    const requiredBraking = approachingBoundary
      ? this.velocity * this.velocity / (2 * Math.abs(distanceToBoundary))
      : 0;
    let result: { offset: number; finished: boolean };
    if (current >= min && current <= max &&
        ((current === max && this.velocity > 0) ||
         (current === min && this.velocity < 0))) {
      result = { offset: current, finished: true };
    } else if (requiredBraking >= DECELERATION) {
      // Integrate braking exactly; a late frame must not carry us across the edge.
      const stopTime = Math.abs(this.velocity) / requiredBraking;
      const elapsed = Math.min(dt, stopTime);
      const acceleration = -Math.sign(this.velocity) * requiredBraking;
      const offset = current + this.velocity * elapsed + acceleration * elapsed * elapsed / 2;
      this.velocity += acceleration * elapsed;
      result = dt >= stopTime
        ? { offset: boundary, finished: true }
        : { offset, finished: false };
    } else {
      result = this.integrate(current, target, dt);
    }
    // Crossing guards apply only from the legal range or toward a recovery edge.
    if (current <= max && result.offset > max) result = { offset: max, finished: true };
    if (current >= min && result.offset < min) result = { offset: min, finished: true };
    if (current < min && result.offset >= min) result = { offset: min, finished: true };
    if (current > max && result.offset <= max) result = { offset: max, finished: true };
    if (result.finished) this.stop();
    const generation = this.generation;
    this.options.setOffset(result.offset);
    // A setter may cancel/snap/restart; neither finish nor schedule the old trip.
    if (generation !== this.generation) return;
    if (result.finished) {
      this.options.onFinish?.();
    } else if (this.running) {
      this.schedule();
    }
  }

  private integrate(
    current: number,
    target: number,
    dt: number,
  ): { offset: number; finished: boolean } {
    let offset = current;
    let timeLeft = dt;

    // Integrate exactly to phase boundaries, rather than applying the final
    // velocity over the entire frame. In particular, braking still travels in
    // the old direction even when this frame includes the zero-velocity point.
    const advance = (
      acceleration: number,
      duration: number,
      finalVelocity: number,
    ): boolean => {
      const elapsed = Math.min(timeLeft, duration);
      offset +=
        this.velocity * elapsed + (acceleration * elapsed * elapsed) / 2;
      this.velocity += acceleration * elapsed;
      timeLeft -= elapsed;
      if (elapsed < duration) return false;
      this.velocity = finalVelocity;
      return true;
    };

    let distance = target - offset;
    const speed = Math.abs(this.velocity);
    const stoppingDistance = (speed * speed) / (2 * DECELERATION);
    if (
      speed > 0 &&
      (Math.sign(this.velocity) !== Math.sign(distance) ||
        stoppingDistance > Math.abs(distance))
    ) {
      // An unreachable nearer/reversed target is not an arrival: brake past it
      // if necessary, stop, then plan the return trip. Never clamp on crossing.
      if (
        !advance(
          -Math.sign(this.velocity) * DECELERATION,
          speed / DECELERATION,
          0,
        )
      ) {
        return { offset, finished: false };
      }
      distance = target - offset;
    }

    if (distance === 0 && this.velocity === 0) {
      return { offset: target, finished: true };
    }

    const direction = Math.sign(distance);
    const initialSpeed = Math.abs(this.velocity);
    // Solve distance = acceleration distance + braking distance. Long trips
    // cap the peak speed and spend the remaining distance cruising.
    const distanceToMaxSpeed =
      (MAX_SPEED * MAX_SPEED - initialSpeed * initialSpeed) /
        (2 * ACCELERATION) +
      (MAX_SPEED * MAX_SPEED) / (2 * DECELERATION);
    // Compare before multiplying distance so even very large finite coordinates
    // do not overflow the peak-speed calculation.
    const peakSpeed =
      Math.abs(distance) >= distanceToMaxSpeed
        ? MAX_SPEED
        : Math.sqrt(
            (2 * ACCELERATION * Math.abs(distance) +
              initialSpeed * initialSpeed) /
              (1 + ACCELERATION / DECELERATION),
          );
    const accelerationTime = Math.max(
      0,
      (peakSpeed - initialSpeed) / ACCELERATION,
    );
    const accelerationDistance =
      ((initialSpeed + peakSpeed) * accelerationTime) / 2;
    const brakingDistance = (peakSpeed * peakSpeed) / (2 * DECELERATION);
    const cruiseDistance = Math.max(
      0,
      Math.abs(distance) - accelerationDistance - brakingDistance,
    );

    if (
      !advance(
        direction * ACCELERATION,
        accelerationTime,
        direction * peakSpeed,
      ) ||
      !advance(
        0,
        peakSpeed > 0 ? cruiseDistance / peakSpeed : 0,
        direction * peakSpeed,
      ) ||
      !advance(-direction * DECELERATION, peakSpeed / DECELERATION, 0)
    ) {
      return { offset, finished: false };
    }
    // All phases completed: publish the exact requested value, not accumulated
    // floating-point integration error.
    return { offset: target, finished: true };
  }
}
