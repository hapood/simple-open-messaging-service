export type ScrollCompletion = { status: 'completed' | 'cancelled' };
export interface ScrollGeometry {
  position: number;
  maximum: number;
}

/** Relative motion only. Geometry compensation belongs to the host and never
 * writes velocity, remaining travel or the integration timestamp. */
export class ChatboxRelativePlayer {
  private operation?: {
    kind: 'target' | 'recovery';
    remaining: number;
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
      write: (position: number) => void;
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
    return this.operation?.remaining ?? 0;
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
      remaining: distance,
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
    if (kind === 'recovery') operation.remaining = this.recovery(geometry);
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
        ? geometry.position + operation.remaining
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
    return geometry;
  }

  private write(
    operation: NonNullable<typeof this.operation>,
    position: number,
  ): void {
    if (this.operation !== operation) return;
    try {
      this.host.write(position);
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
        operation.kind === 'recovery' ? recovery : operation.remaining;
      const acceleration = 6000;
      const desired =
        Math.sign(distance) *
        Math.min(2400, Math.sqrt(2 * acceleration * Math.abs(distance)));
      const previous = operation.velocity;
      const acceleratingTime = Math.min(
        dt,
        Math.abs(desired - previous) / acceleration,
      );
      operation.velocity +=
        Math.sign(desired - previous) * acceleration * acceleratingTime;
      let displacement =
        ((previous + operation.velocity) * acceleratingTime) / 2 +
        operation.velocity * (dt - acceleratingTime);
      const arrived =
        distance === 0 ||
        (Math.sign(displacement) === Math.sign(distance) &&
          Math.abs(displacement) >= Math.abs(distance));
      if (arrived) displacement = distance;
      let position = geometry.position + displacement;
      // Target travel cannot create new overscroll. A moved boundary explicitly
      // skips invisible travel, rather than treating compensation as progress.
      const boundary =
        operation.kind === 'target' &&
        recovery === 0 &&
        (position < 0 || position > geometry.maximum);
      if (boundary)
        position = Math.max(0, Math.min(geometry.maximum, position));
      const actualDisplacement = position - geometry.position;
      this.write(operation, position);
      if (this.operation !== operation) return;
      operation.remaining -= actualDisplacement;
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
