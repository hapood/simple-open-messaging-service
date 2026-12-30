import type { WindowItem } from '../../lib/chat-box/cb-source';
import type { MessageTombs } from './message-entry.directive';

/** Component-local delivery state. Tombs survive retries and repeated source emissions. */
export class EntryResult<T extends { readonly items: readonly WindowItem[] }> {
  private readonly deleted = new Set<number>();
  private ready: T | null = null;
  private stopped = false;

  constructor(private readonly publish: (result: T) => void) {}

  receive(result: T): void {
    if (this.stopped) return;
    this.ready = { ...result, items: result.items.filter((item) =>
      !('seq' in item) || !this.deleted.has(item.seq),
    ) };
    this.publish(this.ready);
  }

  tombs(batch: MessageTombs): void {
    if (this.stopped) return;
    for (const seq of batch.keys()) this.deleted.add(seq);
    if (!this.ready) return;
    const items = this.ready.items.filter((item) => !('seq' in item) || !this.deleted.has(item.seq));
    if (items.length === this.ready.items.length) return;
    this.ready = { ...this.ready, items };
    this.publish(this.ready);
  }

  destroy(): void {
    this.stopped = true;
    this.ready = null;
    this.deleted.clear();
  }
}
