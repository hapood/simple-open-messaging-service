import type { PaddingChange } from './chatbox-padding.contract';

export interface ChatboxPaddingHeights {
  readonly top: number;
  readonly bottom: number;
}

/** Ordered next-state storage. The caller owns scheduling and synchronous DOM
 * application/positioning; this primitive never pretends to render Entries. */
export class ChatboxPadding {
  private applied: ChatboxPaddingHeights;

  constructor(initialBottom = 0) {
    this.applied = { top: 0, bottom: initialBottom };
  }
  private pending: PaddingChange[] = [];
  private applying = false;

  get current(): ChatboxPaddingHeights {
    return this.applied;
  }

  get hasPending(): boolean {
    return this.pending.length > 0;
  }

  request(change: PaddingChange): void {
    if (!Number.isSafeInteger(change.deltaPx))
      throw new Error('Padding delta must be an integer CSS-pixel length');
    const next =
      this.pending.reduce(
        (height, item) =>
          height + (item.side === change.side ? item.deltaPx : 0),
        this.applied[change.side],
      ) + change.deltaPx;
    if (!Number.isSafeInteger(next) || next < 0)
      throw new Error('Invalid resulting padding height');
    this.pending.push({ ...change });
  }

  /** Inactive checks retain everything. Activation uses this same consumer.
   * The required callback must finish DOM application AND positioning before return.
   * Throwing retains the captured prefix; reentrant arrivals are never consumed. */
  check(
    active: boolean,
    apply: (
      next: ChatboxPaddingHeights,
      previous: ChatboxPaddingHeights,
    ) => void,
    // A captured absolute-height change contributes only to this attempt. Do
    // not append it to the queue: a failed render must not replay it twice.
    bottomDelta = 0,
  ): boolean {
    if (!active || this.applying || (!this.pending.length && !bottomDelta)) return false;
    const count = this.pending.length;
    const next = { ...this.applied };
    for (const item of this.pending) next[item.side] += item.deltaPx;
    next.bottom += bottomDelta;
    if (!Number.isSafeInteger(next.bottom) || next.bottom < 0)
      throw new Error('Invalid resulting padding height');
    this.applying = true;
    try {
      apply(next, this.applied);
      this.applied = next;
      this.pending.splice(0, count);
      return true;
    } finally {
      this.applying = false;
    }
  }
}
