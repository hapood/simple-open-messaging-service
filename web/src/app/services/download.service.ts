import { DestroyRef, Injectable, inject } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { MediaSaveCancelledError } from './media-save.service';
import { DOWNLOAD_ADAPTER } from './download/download-adapter.provider';
import type { DownloadRequest, DownloadTask, DownloadTaskEvent } from './download/download.contract';
import { SessionLifecycleService } from './session-lifecycle.service';
import { ClientStorage } from './client-storage';
import type { StoredDownloadRecord } from './download-history-storage';

/** Platform-neutral entry point. Only adapters publishing progress create managed tasks. */
@Injectable({ providedIn: 'root' })
export class DownloadService {
  // TODO: Separate download-list observation from history queries. Subscribe to the
  // current in-flight list and subsequent changes before querying durable successful
  // and failed history, newest first with stable cursor pagination. Consumers merge
  // by download identity; late pages must not overwrite newer completion/removal.
  // Completion moves a task from active observation into successful/failed history.
  // No count-only subscription is needed. Unsubscribing never cancels execution.
  // Keep account isolation, explicit cancellation and file ownership intact.
  private readonly adapter = inject(DOWNLOAD_ADAPTER);
  readonly managedTasks = this.adapter.managedTasks;
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly records = inject(ClientStorage, { optional: true });
  private readonly tasks = new Map<string, DownloadTask>();
  private readonly executions = new Map<string, AbortController>();
  private readonly changes = new Subject<Exclude<DownloadTaskEvent, { type: 'snapshot' }>>();

  constructor() {
    const scope = this.lifecycle.capture();
    const destroyRef = inject(DestroyRef);
    const current = () =>
      !destroyRef.destroyed && this.lifecycle.isCurrent(scope);
    void this.restore(current).catch((error) => {
      if (current())
        console.warn('[download] history restoration failed', error);
    });
    this.lifecycle.invalidated$.subscribe(() => {
      for (const abort of this.executions.values()) abort.abort();
      this.executions.clear();
      for (const id of [...this.tasks.keys()]) this.remove(id);
    });
  }

  watchAll(): Observable<DownloadTaskEvent> { return this.watch(); }

  watchThread(threadId: number): Observable<DownloadTaskEvent> { return this.watch(threadId); }

  private watch(threadId?: number): Observable<DownloadTaskEvent> {
    return new Observable(subscriber => {
      // Queue reentrant mutations until the initial snapshot has been delivered.
      const ids = new Set([...this.tasks.values()].filter(task => threadId === undefined || task.request.threadId === threadId).map(task => task.id));
      const snapshot = [...ids].map(id => this.tasks.get(id)!);
      let ready = false;
      const pending: DownloadTaskEvent[] = [];
      const subscription = this.changes.subscribe(event => {
        if (event.type === 'upsert') {
          if (threadId !== undefined && event.task.request.threadId !== threadId) return;
          ids.add(event.task.id);
        } else if (!ids.delete(event.id)) return;
        if (ready) subscriber.next(event);
        else pending.push(event);
      });
      subscriber.next({ type: 'snapshot', tasks: snapshot });
      ready = true;
      for (const event of pending) subscriber.next(event);
      return subscription;
    });
  }

  download(request: DownloadRequest): Promise<void> {
    return this.execute(crypto.randomUUID(), request);
  }

  retry(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task || task.phase !== 'failed' || this.executions.has(id))
      return Promise.reject(new Error('Download task is not available for retry'));
    return this.execute(id, task.request);
  }

  private execute(id: string, request: DownloadRequest): Promise<void> {
    const captured = { ...request };
    const scope = this.lifecycle.capture();
    const abort = new AbortController();
    this.executions.set(id, abort);
    let result: Promise<void>;
    try {
      // Do not defer: browser download delegation must retain user activation.
      result = this.adapter.download(captured, abort.signal, update => {
        if (abort.signal.aborted || !this.lifecycle.isCurrent(scope)) return;
        const task = { destination: this.tasks.get(id)?.destination ?? null, id, request: captured, ...update };
        this.tasks.set(id, task);
        this.changes.next({ type: 'upsert', task });
        void this.remember(task);
      });
    } catch (error) { result = Promise.reject(error); }
    return result.catch(error => {
      if (!this.lifecycle.isCurrent(scope)) return;
      if (error instanceof MediaSaveCancelledError || abort.signal.aborted) { this.remove(id); return; }
      const task = this.tasks.get(id);
      if (task) {
        const failed: DownloadTask = { ...task, phase: 'failed', error: error instanceof Error ? error.message : String(error) };
        this.tasks.set(id, failed);
        this.changes.next({ type: 'upsert', task: failed });
        void this.remember(failed);
      }
      throw error;
    }).finally(() => this.executions.delete(id));
  }

  cancel(id: string): void {
    const task = this.tasks.get(id);
    // The OS save picker/copy is not cancellable through the download transport.
    if (task?.phase === 'saving') return;
    this.executions.get(id)?.abort();
    this.remove(id);
  }

  async dismiss(id: string, deleteFile = false): Promise<void> {
    if (this.executions.has(id)) return;
    this.remove(id);
    await this.records?.removeDownloadRecord(id, deleteFile);
  }

  async open(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task || task.phase !== 'completed') {
      throw new Error('Download is not completed');
    }
    if (!this.records) {
      throw new Error('Download storage unavailable');
    }
    await this.records.openDownloadRecord(id);
  }

  async clearHistory(deleteFiles: boolean): Promise<void> {
    await this.records?.clearDownloadRecords(deleteFiles);
    for (const [id, task] of [...this.tasks]) {
      if (task.phase === 'completed' || task.phase === 'failed') this.remove(id);
    }
  }

  private async restore(current: () => boolean): Promise<void> {
    const rows = await this.records?.downloadRecords() ?? [];
    if (!current()) return;
    for (const record of rows) {
      if (this.tasks.has(record.id)) continue;
      const task = taskFromRecord(record);
      this.tasks.set(task.id, task);
      this.changes.next({ type: 'upsert', task });
    }
  }

  private async remember(task: DownloadTask): Promise<void> {
    if (task.phase !== 'completed' && task.phase !== 'failed') return;
    await this.records?.putDownloadRecord({
      id: task.id,
      threadId: task.request.threadId,
      path: task.request.path,
      filename: task.request.filename,
      mimeType: task.request.mimeType,
      phase: task.phase,
      error: task.error,
      destination: task.destination ?? null,
      loaded: task.loaded,
      total: task.total,
    });
  }

  private remove(id: string): void {
    if (this.tasks.delete(id)) this.changes.next({ type: 'remove', id });
  }
}

function taskFromRecord(record: StoredDownloadRecord): DownloadTask {
  return {
    id: record.id,
    request: { threadId: record.threadId, path: record.path, filename: record.filename, mimeType: record.mimeType },
    loaded: record.loaded,
    total: record.total,
    phase: record.phase,
    error: record.error,
    destination: record.destination,
  };
}
