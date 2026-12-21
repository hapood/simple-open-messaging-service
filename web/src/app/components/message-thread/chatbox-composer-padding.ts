import type { PaddingChange } from './chatbox-padding.contract';

/** One attachment's measured non-IME occupation, independent of render admission. */
export class ChatboxComposerPadding {
  private requested = 0;
  private detached = false;

  constructor(private readonly requestPadding: (change: PaddingChange) => void) {}

  /** Browser offsetHeight already includes the bar's safe-area padding. */
  observeWeb(height: number): void {
    this.observe(height);
  }

  /** Unknown native geometry contributes no guessed composer height. Never add
   * keyboardHeightPx here: KeyboardInsetService owns the separate IME producer. */
  observeNative(composerHeight: number | null, safeAreaHeight: number): void {
    this.observe((composerHeight ?? 0) + safeAreaHeight);
  }

  private observe(height: number): void {
    if (this.detached) return;
    if (!Number.isSafeInteger(height) || height < 0)
      throw new Error('Invalid measured composer occupation');
    if (height === this.requested) return;
    this.requestPadding({ side: 'bottom', deltaPx: height - this.requested });
    this.requested = height;
  }

  detach(): void {
    if (this.detached) return;
    this.observe(0);
    this.detached = true;
  }
}
