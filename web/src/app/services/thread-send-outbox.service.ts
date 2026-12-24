import { injectPlatform } from './platform-bridge';
import { DestroyRef, Injectable, computed, inject, signal, type Signal } from '@angular/core';
import { ClientStorage } from './client-storage';
import { BrowserSendFiles } from './browser-send-files.service';
import { SessionLifecycleService, type SessionWorkScope } from './session-lifecycle.service';
import type { StoredSendTask } from './send-outbox-storage';
import type { MessagePublicationReceipt } from '../../../../shared/message-publication';

export type PendingSendTask = StoredSendTask;
export type SendPhase = 'sending' | 'failed';

/** History may retire a failed leftover, never an in-flight send. */
export function failedMatchingIntentIds(rows: readonly SendingTask[], messageIds: readonly string[]): string[] {
  const present = new Set(messageIds);
  return rows
    .filter(row => row.execution.phase === 'failed' && present.has(row.task.clientMessageId))
    .map(row => row.task.clientMessageId);
}

export type UploadFailure =
  | { kind: 'interrupted' }
  | { kind: 'attachment-unavailable' }
  | { kind: 'size-limit'; limit: number }
  | { kind: 'transport'; message: string };

export type SendExecution =
  | { kind: 'message'; phase: SendPhase }
  | { kind: 'attachment'; phase: SendPhase; loaded: number; total: number; startedAt: number; failure: UploadFailure | null };

export interface SendingTask {
  readonly task: PendingSendTask;
  readonly execution: SendExecution;
}

function initialExecution(task: PendingSendTask, phase: SendPhase): SendExecution {
  const item = task.item;
  if (!('file' in item) && item.type !== 'GALLERY') return { kind: 'message', phase };
  return { kind: 'attachment', phase, loaded: 0, total: 0, startedAt: 0, failure: phase === 'failed' ? { kind: 'interrupted' } : null };
}

/** Read projection of durable pending intents plus process-local execution state.
 * No rendered cards, attachment ownership callbacks, or independent memory queue live here.
 */
@Injectable({ providedIn: 'root' })
export class ThreadSendOutbox {
  private readonly platform = injectPlatform();
  private readonly database = inject(ClientStorage);
  private readonly browserFiles = inject(BrowserSendFiles);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly projection = signal<ReadonlyMap<string, SendingTask>>(new Map());
  private readonly publications = signal<ReadonlyMap<string, MessagePublicationReceipt>>(new Map());
  private readonly publicationHeads = signal<ReadonlyMap<number, number>>(new Map());
  readonly publishedSequences = this.publicationHeads.asReadonly();
  /** Successful publications awaiting durable cleanup, never retryable tasks. */
  readonly published = computed(() => [...this.publications().values()]);
  readonly tasks = computed(() => [...this.projection().values()].filter(
    row => !this.publications().has(row.task.clientMessageId),
  ));
  readonly failures = computed(() => this.tasks().filter(row => row.execution.phase === 'failed'));
  readonly uploads = computed(() => this.tasks().filter(row => row.execution.kind === 'attachment'));

  private readonly transitions = new Map<string, Promise<unknown>>();
  private readonly removals = new Map<string, Promise<void>>();
  private readonly cleanups = new Map<string, { cancel(): void; promise: Promise<void> }>();
  private disposed = false;

  constructor() {
    const subscription = this.lifecycle.invalidated$.subscribe(() => {
      this.cancelCleanups();
      this.projection.set(new Map());
      this.publications.set(new Map());
      this.publicationHeads.set(new Map());
    });
    inject(DestroyRef).onDestroy(() => {
      this.disposed = true;
      this.cancelCleanups();
      subscription.unsubscribe();
    });
  }

  /** Serialize durable transitions per intent without blocking unrelated sends. */
  private transition<T>(id: string, scope: SessionWorkScope, action: () => Promise<T>): Promise<T> {
    const previous = this.transitions.get(id) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(() => {
      this.lifecycle.assertCurrent(scope);
      return action();
    });
    this.transitions.set(id, pending);
    const release = () => {
      if (this.transitions.get(id) === pending) this.transitions.delete(id);
    };
    void pending.then(release, release);
    return pending;
  }

  private cancelCleanups(): void {
    for (const cleanup of this.cleanups.values()) cleanup.cancel();
  }

  forThread(threadId: number): readonly SendingTask[] {
    return this.tasks().filter(row => row.task.threadId === threadId);
  }

  /** Create once per consumer/binding. No per-view queue or retained subscriber map.
   * Disposing a view never cancels durable sends; account lifetime owns isolation. */
  selectThread(threadId: number): Signal<readonly SendingTask[]> {
    return computed(() => this.forThread(threadId), {
      equal: (previous, next) => previous.length === next.length &&
        previous.every((task, index) => task === next[index]),
    });
  }

  get(clientMessageId: string): SendingTask | undefined {
    return this.projection().get(clientMessageId);
  }

  private restoredScope: SessionWorkScope | null = null;
  private restoring: Promise<void> | null = null;

  /** Existing lifecycle callers serialize database opening/recreation before this call. */
  restore(reset = false): Promise<void> {
    const scope = this.lifecycle.capture();
    if (!reset && this.restoredScope === scope) return this.restoring ?? Promise.resolve();
    this.restoredScope = scope;
    const pending = this.loadProjection(scope, reset);
    this.restoring = pending;
    void pending.then(() => {
      if (this.restoring === pending) this.restoring = null;
    }, () => {
      if (this.restoring === pending) {
        this.restoring = null;
        this.restoredScope = null;
      }
    });
    return pending;
  }

  private async loadProjection(scope: SessionWorkScope, reset: boolean): Promise<void> {
    const tasks = await this.database.pendingSends();
    this.lifecycle.assertCurrent(scope);
    if (reset && this.platform.kind === 'browser') {
      const retainedPaths = new Set(tasks.flatMap(task => {
        const item = task.item;
        return (item.type === 'GALLERY' ? item.files : 'file' in item ? [item.file] : []).map(file => file.path);
      }));
      for (const { task } of this.projection().values()) {
        const item = task.item;
        const files = item.type === 'GALLERY' ? item.files : 'file' in item ? [item.file] : [];
        for (const file of files) {
          if (!retainedPaths.has(file.path)) this.browserFiles.release(file.path);
        }
      }
    }
    this.projection.set(new Map(tasks.map(task => [task.clientMessageId, {
      task, execution: initialExecution(task, 'failed'),
    }])));
  }

  /** Attachment bytes or native files must be ready before admission. */
  async enqueue(task: PendingSendTask): Promise<void> {
    const scope = this.lifecycle.capture();
    await this.transition(task.clientMessageId, scope, async () => {
      await this.database.enqueuePendingSend(task);
      this.lifecycle.assertCurrent(scope);
      this.projection.update(previous => new Map(previous).set(task.clientMessageId, {
        task, execution: initialExecution(task, 'sending'),
      }));
    });
  }

  /** Retry reads the authoritative request, never a card or a retained callback. */
  async retry(clientMessageId: string): Promise<PendingSendTask | null> {
    const selected = this.get(clientMessageId);
    const eligible = () => selected?.execution.phase === 'failed' &&
      this.get(clientMessageId) === selected &&
      !this.publications().has(clientMessageId) && !this.removals.has(clientMessageId);
    if (!eligible()) return null;
    const scope = this.lifecycle.capture();
    return this.transition(clientMessageId, scope, async () => {
      if (!eligible()) return null;
      const task = await this.database.pendingSend(clientMessageId);
      this.lifecycle.assertCurrent(scope);
      if (!task || !eligible()) return null;
      this.projection.update(previous => new Map(previous).set(clientMessageId, {
        task, execution: initialExecution(task, 'sending'),
      }));
      return task;
    });
  }

  setPhase(clientMessageId: string, phase: SendPhase): void {
    if (this.publications().has(clientMessageId) || this.removals.has(clientMessageId)) return;
    this.projection.update(previous => {
      const row = previous.get(clientMessageId);
      return row ? new Map(previous).set(clientMessageId, {
        task: row.task, execution: row.execution.kind === 'attachment'
          ? { ...row.execution, phase, failure: phase === 'failed' ? row.execution.failure : null }
          : { ...row.execution, phase },
      }) : previous;
    });
  }

  failUpload(clientMessageId: string, failure: UploadFailure): void {
    if (this.publications().has(clientMessageId) || this.removals.has(clientMessageId)) return;
    this.projection.update(previous => {
      const row = previous.get(clientMessageId);
      if (!row || row.execution.kind !== 'attachment') return previous;
      return new Map(previous).set(clientMessageId, {
        task: row.task, execution: { ...row.execution, phase: 'failed', failure },
      });
    });
  }

  setProgress(clientMessageId: string, loaded: number, total: number, startedAt: number): void {
    this.projection.update(previous => {
      const row = previous.get(clientMessageId);
      if (!row || row.execution.kind !== 'attachment') return previous;
      return new Map(previous).set(clientMessageId, {
        task: row.task, execution: { ...row.execution, loaded, total, startedAt },
      });
    });
  }

  /** Record publication before retiring execution so the visible status has no empty frame.
   * Callers must validate their captured session scope before publishing a response. */
  async confirmPublished(receipt: MessagePublicationReceipt): Promise<void> {
    const scope = this.lifecycle.capture();
    this.lifecycle.assertCurrent(scope);
    const row = this.get(receipt.clientMessageId);
    if (!row || row.task.threadId !== receipt.threadId) return;
    if (!Number.isSafeInteger(receipt.seq) || receipt.seq <= 0)
      throw new Error('Invalid publication sequence');
    this.publications.update(previous => new Map(previous).set(receipt.clientMessageId, receipt));
    this.publicationHeads.update(previous => new Map(previous).set(
      receipt.threadId, Math.max(previous.get(receipt.threadId) ?? 0, receipt.seq),
    ));
    await this.reconcilePublication(receipt.clientMessageId, scope);
  }

  /** Publication is terminal even when local deletion temporarily fails. Retry only cleanup,
   * never the transport. After a restart the original durable intent can replay idempotently. */
  private reconcilePublication(id: string, scope: SessionWorkScope): Promise<void> {
    const existing = this.cleanups.get(id);
    if (existing) return existing.promise;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 250;
    let cancelled = false;
    const cleanup = {
      promise: Promise.resolve(),
      cancel: () => {
        cancelled = true;
        clearTimeout(timer);
        scope.signal.removeEventListener('abort', cleanup.cancel);
        if (this.cleanups.get(id) === cleanup) this.cleanups.delete(id);
      },
    };
    const attempt = async () => {
      if (cancelled || this.disposed || !this.lifecycle.isCurrent(scope)) {
        cleanup.cancel();
        return;
      }
      try {
        await this.remove(id);
        cleanup.cancel();
      } catch {
        if (cancelled || this.disposed || !this.lifecycle.isCurrent(scope)) {
          cleanup.cancel();
          return;
        }
        timer = setTimeout(() => { void attempt(); }, delay);
        delay = Math.min(delay * 2, 30_000);
      }
    };
    this.cleanups.set(id, cleanup);
    scope.signal.addEventListener('abort', cleanup.cancel, { once: true });
    cleanup.promise = attempt();
    return cleanup.promise;
  }

  // TODO: Replace retained presentation receipts with lossless publication events.
  // Consumers own display convergence; no preview acknowledgement may retire facts
  // for other consumers. Preserve terminal guards until durable cleanup succeeds,
  // then release receipt bookkeeping independently of any rendered conversation.

  /** Canonical server messages can confirm multiple parts represented by one gallery row. */
  async confirm(threadId: number, clientMessageIds: readonly string[]): Promise<void> {
    const scope = this.lifecycle.capture();
    const selected = [...new Set(clientMessageIds)].map(id => ({ id, row: this.get(id) }));
    await Promise.all(selected.map(({ id, row }) => {
      const eligible = () => row?.task.threadId === threadId && row.execution.phase === 'failed' &&
        this.get(id) === row && !this.publications().has(id) && !this.removals.has(id);
      if (!eligible()) return Promise.resolve();
      return this.transition(id, scope, async () => {
        if (!eligible()) return;
        const task = await this.database.pendingSend(id);
        this.lifecycle.assertCurrent(scope);
        if (task?.threadId !== threadId || !eligible()) return;
        await this.deleteRecord(id, task, scope);
      });
    }));
  }

  /** Caller stops execution before removal and releases native files after the row is deleted. */
  remove(clientMessageId: string): Promise<void> {
    const existing = this.removals.get(clientMessageId);
    if (existing) return existing;
    const scope = this.lifecycle.capture();
    const pending = this.transition(clientMessageId, scope, async () => {
      const task = await this.database.pendingSend(clientMessageId);
      this.lifecycle.assertCurrent(scope);
      await this.deleteRecord(clientMessageId, task, scope);
    });
    // Reserve terminal removal synchronously so an outstanding retry read cannot claim execution.
    this.removals.set(clientMessageId, pending);
    const release = () => {
      if (this.removals.get(clientMessageId) === pending) this.removals.delete(clientMessageId);
    };
    void pending.then(release, release);
    return pending;
  }

  private async deleteRecord(clientMessageId: string, task: PendingSendTask | null, scope: SessionWorkScope): Promise<void> {
    await this.database.removePendingSend(clientMessageId);
    this.lifecycle.assertCurrent(scope);
    if (task) this.releaseBrowserFiles(task);
    this.projection.update(previous => {
      const next = new Map(previous);
      next.delete(clientMessageId);
      return next;
    });
    // Release only the terminal guard after durable deletion. The per-thread
    // publication head remains available to independent display consumers.
    if (this.publications().has(clientMessageId)) {
      this.publications.update(previous => {
        const next = new Map(previous);
        next.delete(clientMessageId);
        return next;
      });
    }
    this.cleanups.get(clientMessageId)?.cancel();
  }

  private releaseBrowserFiles(task: PendingSendTask): void {
    if ((this.platform.kind !== 'browser')) return;
    const item = task.item;
    const files = item.type === 'GALLERY' ? item.files : 'file' in item ? [item.file] : [];
    for (const file of files) this.browserFiles.release(file.path);
  }

  /** Called by existing account cleanup after execution has been cancelled. */
  async clear(): Promise<void> {
    const scope = this.lifecycle.capture();
    this.cancelCleanups();
    await Promise.allSettled(this.transitions.values());
    this.lifecycle.assertCurrent(scope);
    const tasks = await this.database.pendingSends();
    this.lifecycle.assertCurrent(scope);
    await this.database.clearPendingSends();
    this.lifecycle.assertCurrent(scope);
    for (const task of tasks) this.releaseBrowserFiles(task);
    this.projection.set(new Map());
    this.publications.set(new Map());
    this.publicationHeads.set(new Map());
  }
}
