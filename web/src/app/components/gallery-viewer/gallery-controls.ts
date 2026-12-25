import { computed, signal } from '@angular/core';

/** Pointer capabilities can change without reopening the dialog. */
export class GalleryControls {
  readonly visible = signal(true);
  /** True only when the user explicitly tapped/toggled chrome off into pure-view mode. */
  readonly dismissed = signal(false);
  readonly info = signal(false);
  readonly touch = signal(matchMedia('(pointer: coarse)').matches);
  readonly overRail = signal(false);
  readonly keyboard = signal(false);
  readonly rail = computed(() => !this.info() && (this.keyboard() || this.overRail() || (this.touch() && this.visible())));
  private hide?: ReturnType<typeof setTimeout>;
  private leave?: ReturnType<typeof setTimeout>;

  reveal(): void {
    this.dismissed.set(false);
    this.visible.set(true);
    clearTimeout(this.hide);
    this.hide = setTimeout(() => this.visible.set(false), this.touch() ? 2500 : 2000);
  }

  toggle(): void {
    clearTimeout(this.hide);
    const next = !this.visible();
    this.visible.set(next);
    this.dismissed.set(!next);
    this.keyboard.set(false);
    this.overRail.set(false);
  }

  pointer(type: string): void {
    this.keyboard.set(false);
    if (type === 'touch') this.touch.set(true);
    else if (type === 'mouse') this.touch.set(false);
    if (this.touch()) this.overRail.set(false);
  }

  hover(bottom: boolean, pinned: boolean): void {
    this.pointer('mouse');
    this.reveal();
    if (pinned) clearTimeout(this.hide);
    if (bottom) {
      clearTimeout(this.leave);
      this.leave = undefined;
      this.overRail.set(true);
    } else if (this.overRail() && !this.leave) {
      this.leave = setTimeout(() => {
        this.leave = undefined;
        this.overRail.set(false);
      }, 300);
    }
  }

  destroy(): void {
    clearTimeout(this.hide);
    clearTimeout(this.leave);
  }
}
