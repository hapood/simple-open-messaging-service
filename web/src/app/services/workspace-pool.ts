import type { ChatboxHostRef } from '../components/message-thread/chatbox-host.contract';

/** Owns committed hosts only. Workspace chooses eviction candidates in tab order. */
export class WorkspacePool {
  private readonly hosts = new Set<ChatboxHostRef>();

  constructor(readonly capacity = 5) {
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new Error('Workspace capacity must be a positive integer');
  }

  find(predicate: (host: ChatboxHostRef) => boolean): ChatboxHostRef | undefined {
    for (const host of this.hosts) if (predicate(host)) return host;
    return undefined;
  }

  get full(): boolean {
    return this.hosts.size >= this.capacity;
  }

  add(host: ChatboxHostRef): void {
    if (this.hosts.has(host)) return;
    if (this.full) throw new Error('Evict or reuse a host before adding another');
    this.hosts.add(host);
  }

  /** Transfer a reusable hidden host to the pending open until it commits. */
  take(host: ChatboxHostRef): void {
    if (host.show() || !this.hosts.delete(host)) throw new Error('Host is not available for reuse');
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
