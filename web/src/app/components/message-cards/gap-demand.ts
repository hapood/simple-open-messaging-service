import type { Observable, Subscription } from 'rxjs';

/** Notifications are admitted before demand. A wake during loading schedules
 * exactly one further bounded read; only interval events, never page commits, wake it. */
export class GapDemand<T> {
  private subscription?: Subscription;
  private running = false;
  private dirty = false;
  private stopped = false;
  private readonly abort = () => this.destroy();
  constructor(
    events: Observable<void>,
    private readonly signal: AbortSignal,
    private readonly read: () => Promise<T>,
    private readonly receive: (value: T) => void,
    private readonly failed: (error: unknown) => void,
  ) {
    signal.addEventListener('abort', this.abort, { once: true });
    if (signal.aborted) { this.destroy(); return; }
    this.subscription = events.subscribe({ next: () => this.wake(), error: (error: unknown) => {
      if (!this.stopped) this.failed(error);
    } });
    if (this.stopped) this.subscription.unsubscribe();
    // The server interval's initial event (native: committed initial page) starts
    // loading, so a local initial fetch cannot race remote subscription registration.
  }
  private wake(): void {
    if (this.stopped || this.signal.aborted) return;
    this.dirty = true;
    if (!this.running) void this.run();
  }
  private async run(): Promise<void> {
    this.running = true;
    try {
      while (this.dirty && !this.stopped && !this.signal.aborted) {
        this.dirty = false;
        try {
          const value = await this.read();
          if (!this.stopped && !this.signal.aborted) this.receive(value);
        } catch (error) {
          if (!this.stopped && !this.signal.aborted) this.failed(error);
          break;
        }
      }
    } finally { this.running = false; }
  }
  destroy(): void {
    this.stopped = true;
    this.signal.removeEventListener('abort', this.abort);
    this.subscription?.unsubscribe();
  }
}
