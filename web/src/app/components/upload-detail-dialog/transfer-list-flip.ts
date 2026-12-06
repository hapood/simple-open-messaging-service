/**
 * Transform-only FLIP choreographer for fixed-height virtualized transfer lists.
 *
 * When a transfer row exits or changes bucket (e.g. failed items promoted to top, or completed/cancelled
 * rows removed), CDK Virtual Scroll updates the underlying slot positions immediately. This helper measures
 * the mounted `[data-transfer-id]` rows inside the viewport and animates any vertical delta exclusively via
 * Web Animations `transform: translateY(...)`, preserving the CSS Integer-Pixel Rule and virtual-scroll
 * height invariants.
 */
export class TransferListFlipAnimator {
  private previousOffsets = new Map<string, number>();
  private readonly running = new Map<string, Animation>();

  sync(viewportEl: HTMLElement | null | undefined, orderedIds: readonly string[]): void {
    if (!viewportEl) {
      this.previousOffsets.clear();
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    const scrollTop = viewportEl.scrollTop;
    const viewportTop = viewportEl.getBoundingClientRect().top;
    const rows = Array.from(
      viewportEl.querySelectorAll<HTMLElement>('[data-transfer-id]'),
    );

    const nextOffsets = new Map<string, number>();
    for (const row of rows) {
      const id = row.dataset['transferId'];
      if (!id || row.dataset['transferExiting'] === 'true') continue;
      // Content-space Y coordinate (invariant to scrollTop unless the user is actively scrolling).
      const contentTop = Math.round(row.getBoundingClientRect().top - viewportTop + scrollTop);
      nextOffsets.set(id, contentTop);

      const prevTop = this.previousOffsets.get(id);
      if (prevTop === undefined || reducedMotion) continue;
      const deltaY = prevTop - contentTop;
      if (Math.abs(deltaY) < 2) continue;

      this.running.get(id)?.cancel();
      if (typeof row.animate === 'function') {
        const anim = row.animate(
          [
            { transform: `translateY(${deltaY}px)` },
            { transform: 'translateY(0px)' },
          ],
          {
            duration: 240,
            easing: 'cubic-bezier(0.2, 0, 0, 1)',
          },
        );
        this.running.set(id, anim);
        const clear = () => {
          if (this.running.get(id) === anim) this.running.delete(id);
        };
        anim.onfinish = clear;
        anim.oncancel = clear;
      }
    }

    // Keep offsets only for live items so re-added IDs start cleanly.
    const live = new Set(orderedIds);
    for (const id of [...nextOffsets.keys()]) {
      if (!live.has(id)) nextOffsets.delete(id);
    }
    this.previousOffsets = nextOffsets;
  }

  dispose(): void {
    for (const anim of this.running.values()) anim.cancel();
    this.running.clear();
    this.previousOffsets.clear();
  }
}
