export type ScrollCompletion = { status: 'completed' | 'cancelled' };
export interface ScrollGeometry {
  position: number;
  maximum: number;
}

const TARGET_OMEGA = 18;
const RECOVERY_OMEGA = 22;
const TARGET_MAX_SPEED = 3000;
const SNAP_DISTANCE_PX = 0.5;
const SNAP_VELOCITY_PX_PER_S = 12;

export const LONG_TRAVEL_SKIP_VIEWPORTS = 2.5;
export const LONG_TRAVEL_REVEAL_VIEWPORTS = 1.5;

/** Compute an optional silent pre-jump before animated travel so multi-screen
 * in-window navigation settles within ~400ms instead of cruising for seconds. */
export function planTargetTravel(
  position: number,
  target: number,
  viewportHeight: number,
): { preJumpPosition?: number; travelDistance: number } {
  const distance = target - position;
  if (
    viewportHeight > 0 &&
    Math.abs(distance) > LONG_TRAVEL_SKIP_VIEWPORTS * viewportHeight
  ) {
    const revealDistance =
      Math.sign(distance) * LONG_TRAVEL_REVEAL_VIEWPORTS * viewportHeight;
    return {
      preJumpPosition: target - revealDistance,
      travelDistance: revealDistance,
    };
  }
  return { travelDistance: distance };
}

function springStep(
  distance: number,
  velocity: number,
  dt: number,
  omega: number,
): { displacement: number; velocity: number } {
  const x0 = -distance;
  const exp = Math.exp(-omega * dt);
  const c2 = velocity + omega * x0;
  const x1 = (x0 + c2 * dt) * exp;
  const v1 = (velocity - c2 * omega * dt) * exp;
  return { displacement: x1 - x0, velocity: v1 };
}

function integrateSpringMotion(
  distance: number,
  velocity: number,
  dt: number,
  kind: 'target' | 'recovery',
): { displacement: number; velocity: number; arrived: boolean } {
  if (distance === 0) return { displacement: 0, velocity: 0, arrived: true };
  if (dt <= 0) return { displacement: 0, velocity, arrived: false };

  const omega = kind === 'recovery' ? RECOVERY_OMEGA : TARGET_OMEGA;
  const direction = Math.sign(distance);
  let remainingDistance = distance;
  let currentVelocity = velocity;
  let remainingTime = dt;
  let totalDisplacement = 0;

  if (kind === 'target') {
    const cap = TARGET_MAX_SPEED;
    const brakeDistance = (2 * cap) / omega;

    // 1. Accelerate via analytical spring until reaching cruise cap (if peak exceeds cap).
    if (direction * currentVelocity < cap) {
      const full = springStep(
        remainingDistance,
        currentVelocity,
        remainingTime,
        omega,
      );
      const x0 = -remainingDistance;
      const c2 = currentVelocity + omega * x0;
      let peakExceeds = direction * full.velocity > cap;
      if (!peakExceeds && direction * c2 < 0) {
        const tPeak = (currentVelocity + c2 / omega) / c2;
        if (tPeak > 0 && tPeak < remainingTime) {
          const peak = springStep(
            remainingDistance,
            currentVelocity,
            tPeak,
            omega,
          );
          if (direction * peak.velocity > cap) peakExceeds = true;
        }
      }

      if (!peakExceeds) {
        totalDisplacement += full.displacement;
        remainingDistance -= full.displacement;
        currentVelocity = full.velocity;
        remainingTime = 0;
      } else {
        let high = remainingTime;
        if (direction * c2 < 0) {
          const tPeak = (currentVelocity + c2 / omega) / c2;
          if (tPeak > 0 && tPeak < high) high = tPeak;
        }
        let low = 0;
        for (let i = 0; i < 24; i++) {
          const mid = (low + high) / 2;
          const sample = springStep(
            remainingDistance,
            currentVelocity,
            mid,
            omega,
          );
          if (direction * sample.velocity < cap) low = mid;
          else high = mid;
        }
        const hit = springStep(
          remainingDistance,
          currentVelocity,
          high,
          omega,
        );
        totalDisplacement += hit.displacement;
        remainingDistance -= hit.displacement;
        currentVelocity = direction * cap;
        remainingTime -= high;
      }
    }

    // 2. Cruise at capped speed until entering the C^2-continuous spring braking zone.
    if (remainingTime > 0 && direction * currentVelocity >= cap) {
      currentVelocity = direction * cap;
      const excessDistance = Math.abs(remainingDistance) - brakeDistance;
      if (excessDistance > 0) {
        const cruiseTime = Math.min(remainingTime, excessDistance / cap);
        const cruiseDisplacement = currentVelocity * cruiseTime;
        totalDisplacement += cruiseDisplacement;
        remainingDistance -= cruiseDisplacement;
        remainingTime -= cruiseTime;
      }
    }
  }

  // 3. Analytical critically damped spring for braking / short travel / recovery.
  if (remainingTime > 0) {
    const rest = springStep(
      remainingDistance,
      currentVelocity,
      remainingTime,
      omega,
    );
    totalDisplacement += rest.displacement;
    remainingDistance -= rest.displacement;
    currentVelocity = rest.velocity;
  }

  const crossed =
    Math.sign(totalDisplacement) === direction &&
    Math.abs(totalDisplacement) >= Math.abs(distance);
  const settled =
    Math.abs(remainingDistance) <= SNAP_DISTANCE_PX &&
    Math.abs(currentVelocity) <= SNAP_VELOCITY_PX_PER_S;

  if (crossed || settled) {
    return { displacement: distance, velocity: 0, arrived: true };
  }
  return {
    displacement: totalDisplacement,
    velocity: currentVelocity,
    arrived: false,
  };
}

/** Relative motion only. Geometry compensation belongs to the host and never
 * writes velocity, remaining travel or the integration timestamp. */
export class ChatboxRelativePlayer {
  private operation?: {
    kind: 'target' | 'recovery';
    startPosition: number;
    lastLanding: number;
    totalDistance: number;
    springRemaining: number;
    velocity: number;
    time: number;
    complete?: (result: ScrollCompletion) => void;
  };
  private frame?: number;
  private generation = 0;
  private settlement = 0;

  constructor(
    private readonly host: {
      read: () => ScrollGeometry;
      /** Return the actual landing before any subsequent layout compensation. */
      write: (position: number) => number;
      settled: () => void;
      reducedMotion: () => boolean;
    },
  ) {}

  get running(): boolean {
    return !!this.operation;
  }
  get velocity(): number {
    return this.operation?.velocity ?? 0;
  }
  get remaining(): number {
    const op = this.operation;
    if (!op) return 0;
    return op.kind === 'target'
      ? op.totalDistance - (op.lastLanding - op.startPosition)
      : op.springRemaining;
  }

  travel(distance: number, complete: (result: ScrollCompletion) => void): void {
    this.start('target', distance, complete);
  }

  recover(): void {
    if (this.running) return;
    this.start('recovery', 0);
  }

  private start(
    kind: 'target' | 'recovery',
    distance: number,
    complete?: (result: ScrollCompletion) => void,
  ): void {
    const velocity = this.velocity;
    const generation = ++this.generation;
    if (this.operation) this.settle(this.operation, 'cancelled');
    // Cancellation callbacks may have started a successor or cancelled this request.
    if (generation !== this.generation) {
      complete?.({ status: 'cancelled' });
      return;
    }
    const operation = (this.operation = {
      kind,
      startPosition: 0,
      lastLanding: 0,
      totalDistance: distance,
      springRemaining: distance,
      velocity,
      time: performance.now(),
      complete,
    });
    const geometry = this.read(operation);
    if (!geometry) return;
    if (!Number.isFinite(distance)) {
      this.settle(operation, 'cancelled');
      return;
    }
    operation.startPosition = operation.lastLanding = geometry.position;
    if (kind === 'recovery') operation.springRemaining = this.recovery(geometry);
    const reducedMotion = this.host.reducedMotion();
    if (this.operation !== operation) return;
    if (reducedMotion) this.finishAnimation();
    else this.schedule(operation);
  }

  cancel(): void {
    // Also invalidate a start suspended inside its predecessor's callback.
    ++this.generation;
    const operation = this.operation;
    if (operation) this.settle(operation, 'cancelled');
  }

  /** Snap accepted travel, then independently legalize final geometry. No queues. */
  finishAnimation(): void {
    const operation = this.operation;
    if (!operation) return;
    const geometry = this.read(operation);
    if (!geometry) return;
    const position =
      operation.kind === 'target'
        ? operation.startPosition + operation.totalDistance
        : geometry.position + this.recovery(geometry);
    this.write(operation, Math.max(0, Math.min(geometry.maximum, position)));
    this.settle(operation, 'completed');
  }

  private recovery(geometry: ScrollGeometry): number {
    return (
      Math.max(0, Math.min(geometry.maximum, geometry.position)) -
      geometry.position
    );
  }

  private read(
    operation: NonNullable<typeof this.operation>,
  ): ScrollGeometry | undefined {
    let geometry: ScrollGeometry;
    try {
      geometry = this.host.read();
    } catch {
      this.settle(operation, 'cancelled');
      return;
    }
    if (this.operation !== operation) return;
    if (
      !Number.isFinite(geometry.position) ||
      !Number.isFinite(geometry.maximum) ||
      geometry.maximum < 0
    ) {
      this.settle(operation, 'cancelled');
      return;
    }
    // Rebase only by actual movement between writes (e.g. a top inset or
    // prepended history). A changed maximum alone never moves the origin.
    if (operation.kind === 'target') {
      operation.startPosition += geometry.position - operation.lastLanding;
      operation.lastLanding = geometry.position;
    }
    return geometry;
  }

  private write(
    operation: NonNullable<typeof this.operation>,
    position: number,
  ): void {
    if (this.operation !== operation) return;
    try {
      const landed = this.host.write(position);
      operation.lastLanding = landed;
    } catch {
      this.settle(operation, 'cancelled');
    }
  }

  private schedule(operation: NonNullable<typeof this.operation>): void {
    if (this.operation !== operation) return;
    this.frame = requestAnimationFrame((time) => {
      if (this.operation !== operation) return;
      this.frame = undefined;
      const geometry = this.read(operation);
      if (!geometry) return;
      const recovery = this.recovery(geometry);
      // Geometry is rechecked BEFORE integrating stale recovery velocity.
      if (operation.kind === 'recovery' && recovery === 0) {
        this.settle(operation, 'cancelled');
        return;
      }
      const dt = Math.max(0, Math.min(32, time - operation.time)) / 1000;
      operation.time = Math.max(operation.time, time);
      const distance =
        operation.kind === 'recovery' ? recovery : operation.springRemaining;
      const step = integrateSpringMotion(
        distance,
        operation.velocity,
        dt,
        operation.kind,
      );
      operation.velocity = step.velocity;
      const displacement = step.displacement;
      const arrived = step.arrived;
      // Integrate continuously even when a frame moves less than one device pixel.
      operation.springRemaining = arrived ? 0 : distance - displacement;
      let position = operation.kind === 'target'
        ? operation.startPosition + (operation.totalDistance - operation.springRemaining)
        : geometry.position + displacement;
      // Target travel cannot create new overscroll. A moved boundary explicitly
      // skips invisible travel, rather than treating compensation as progress.
      const boundary =
        operation.kind === 'target' &&
        recovery === 0 &&
        (position < 0 || position > geometry.maximum);
      if (boundary)
        position = Math.max(0, Math.min(geometry.maximum, position));
      this.write(operation, position);
      if (this.operation !== operation) return;
      if (arrived || boundary) this.settle(operation, 'completed');
      else this.schedule(operation);
    });
  }

  private settle(
    operation: NonNullable<typeof this.operation>,
    status: ScrollCompletion['status'],
  ): void {
    if (this.operation !== operation) return;
    this.operation = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    // Release ownership before user code; never clear a reentrant successor or
    // notify twice when that successor also finishes synchronously.
    const settlement = ++this.settlement;
    operation.complete?.({ status });
    if (!this.operation && settlement === this.settlement) this.host.settled();
  }
}
