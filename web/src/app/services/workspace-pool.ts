import type { ChatboxHostRef } from '../components/message-thread/chatbox-host.contract';

export type WrapperState = 'hidden' | 'opening' | 'shown' | 'closing';

/** Visual transition token only; owned by workspace, never host activation. */
export interface WorkspaceMotion {
  readonly destination: 'shown' | 'hidden';
}

/** Actual host refs ordered least-to-most recently used. No panel state mirror,
 * registration ownership, navigation selection or animation state lives here. */
export class WorkspacePool {
  private readonly hosts = new Set<ChatboxHostRef>();

  constructor(readonly capacity = 5) {
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new Error('Workspace capacity must be a positive integer');
  }

  find(predicate: (host: ChatboxHostRef) => boolean): ChatboxHostRef | undefined {
    return [...this.hosts].find(predicate);
  }

  /** Candidate only. The typed workspace owner decides reuse versus destruction. */
  get oldest(): ChatboxHostRef | undefined {
    return this.hosts.values().next().value;
  }

  get full(): boolean {
    return this.hosts.size >= this.capacity;
  }

  add(host: ChatboxHostRef): void {
    if (this.hosts.has(host)) return;
    if (this.full) throw new Error('Evict or reuse a host before adding another');
    this.hosts.add(host);
  }

  touch(host: ChatboxHostRef): void {
    if (!this.hosts.delete(host)) return;
    this.hosts.add(host);
  }

  destroy(host: ChatboxHostRef): void {
    if (!this.hosts.delete(host)) return;
    host.destroy();
  }

  destroyAll(): void {
    const owned = [...this.hosts];
    this.hosts.clear();
    const errors: unknown[] = [];
    for (const host of owned) {
      try {
        host.destroy();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Workspace host cleanup failed');
  }
}

// TODO: Migrate the wrapper to actual Angular host refs; old panels/slots/frontSlotId,
// readiness events and pool navigation methods are intentionally removed, not adapted.
// Workspace owns tab descriptors/order, selected navigation and interruptible motion.
// First find bound content; otherwise choose the oldest candidate when full. Reuse
// only a compatible host type by replacing its binding/scene; destroy incompatible
// hosts and create the required type. Define typed bind/navigation capabilities before
// implementing this flow; do not infer host type from nullable binding info.
// Workspace invokes host activation, not the pool. For hide/tab-mode exit read global
// active once and find this pool's host by host.info signal-reference equality.
// Unbind retains actual scene DOM; explicit destruction/Angular replacement removes it.
// Host destroy must also release its owning ComponentRef exactly once through its
// creation owner. No animation completion, readiness callback or pool state does so.
// Audit composer save/dismiss before switching owners and account-scoped late results.
