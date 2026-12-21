/** One category's non-resetting coalescing timer. Blocked checks do not reschedule
 * themselves: lifecycle/readiness/motion events explicitly retry retained work. */
export class ChatboxCheckSchedule {
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly signal: AbortSignal,
    private readonly check: () => void,
  ) {
    signal.addEventListener('abort', () => this.cancel(), { once: true });
  }

  request(): void {
    if (this.signal.aborted || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.signal.aborted) this.check();
    }, 100);
  }

  cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
