/** Actual Web Animation lifetimes, never a timer or a mirrored expiry time. */
export class ChatboxHighlightMotion {
  private readonly animations = new Set<
    Pick<Animation, 'addEventListener' | 'cancel'>
  >();
  constructor(private readonly settled: () => void) {}
  get running(): boolean {
    return this.animations.size > 0;
  }

  track(animation: Pick<Animation, 'addEventListener' | 'cancel'>): void {
    this.animations.add(animation);
    const finish = () => {
      if (!this.animations.delete(animation)) return;
      if (!this.running) this.settled();
    };
    animation.addEventListener('finish', finish, { once: true });
    animation.addEventListener('cancel', finish, { once: true });
  }

  cancel(): void {
    const animations = [...this.animations];
    this.animations.clear();
    for (const animation of animations) animation.cancel();
  }
}
