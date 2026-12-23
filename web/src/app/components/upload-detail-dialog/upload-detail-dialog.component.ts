import {
CdkFixedSizeVirtualScroll,
CdkVirtualForOf,
CdkVirtualScrollViewport,
} from '@angular/cdk/scrolling';
import {
afterRenderEffect,
ChangeDetectionStrategy,
Component,
computed,
DestroyRef,
effect,
inject,
input,
signal,
untracked,
viewChild,
} from '@angular/core';
import { toObservable,toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslocoPipe,TranslocoService } from '@jsverse/transloco';
import { scan,switchMap } from 'rxjs';
import { parseTextMessageContent } from '../../../../../shared/text-message-content';
import {
BrowserSendFiles,
SendAttachmentUnavailableError,
} from '../../services/browser-send-files.service';
import { DialogRef,DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import {
MediaTransferService,
reduceUploadTasks,
} from '../../services/media-transfer.service';
import type { SendingTask } from '../../services/thread-send-outbox.service';

import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import {
categorizeFilename,
fileExt,
formatBytes,
type FileCategory,
} from '../message-cards/file-meta.util';
import { PageHeaderComponent } from '../page-header/page-header.component';
import { TransferListFlipAnimator } from './transfer-list-flip';
import { TransferSpeedMeter } from './transfer-speed-meter';

export const TRANSFER_ROW_HEIGHT = 80;
const COMPLETE_EXIT_MS = 220;
const DISMISS_EXIT_MS = 180;

export interface UploadPresentation {
  clientMessageId: string;
  kind: 'attachment' | 'message';
  name: string;
  primaryFileName: string;
  fileCount: number;
  size: number;
  loaded: number;
  startedAt: number;
  order: number;
  status: 'uploading' | 'queued' | 'failed';
  failure: string | null;
  exiting?: 'complete' | 'dismiss';
}

interface ExitingHold {
  readonly row: UploadPresentation;
  readonly index: number;
  readonly mode: 'complete' | 'dismiss';
}

@Component({
  selector: 'app-upload-detail-dialog',
  standalone: true,
  imports: [
    TranslocoPipe,
    PageHeaderComponent,
    MatButtonModule,
    MatProgressBarModule,
    CdkVirtualScrollViewport,
    CdkVirtualForOf,
    CdkFixedSizeVirtualScroll,
  ],
  templateUrl: './upload-detail-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './upload-detail-dialog.component.scss',
})
export class UploadDetailDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'adaptive',
    width: 560,
    height: 640,
  };

  private readonly dialogRef = inject(DialogRef);

  requestBack(): void { this.close(); }

  readonly rowHeight = TRANSFER_ROW_HEIGHT;
  readonly threadId = input.required<number>();
  private readonly transloco = inject(TranslocoService);
  private readonly transfers = inject(MediaTransferService);
  private readonly viewport = viewChild(CdkVirtualScrollViewport);
  private readonly flip = new TransferListFlipAnimator();

  private readonly uploadTasks = toSignal(
    toObservable(this.threadId).pipe(
      switchMap((threadId) =>
        this.transfers
          .watchThread(threadId)
          .pipe(scan(reduceUploadTasks, [] as readonly SendingTask[])),
      ),
    ),
    { initialValue: [] },
  );
  private readonly browserFiles = inject(BrowserSendFiles);
  private readonly speedMeter = new TransferSpeedMeter();
  private readonly speedClock = signal(performance.now());
  private readonly previewUrls = signal<ReadonlyMap<string, string>>(new Map());

  private nextArrivalOrder = 0;
  private readonly arrivalOrder = new Map<string, number>();
  private readonly dismissedIds = new Set<string>();
  private readonly exitingHolds = signal<ReadonlyMap<string, ExitingHold>>(
    new Map(),
  );
  private readonly exitTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private previousLiveRows: readonly UploadPresentation[] = [];

  readonly messageActions = input<{
    cancel(cid: string): Promise<void>;
    retry(cid: string): Promise<void>;
  }>({
    cancel: async () => undefined,
    retry: async () => undefined,
  });
  readonly messageActionPending = signal(new Set<string>());
  readonly messageActionFailed = signal(new Set<string>());

  private readonly sending = inject(SendingTaskPresentation);
  readonly messages = computed(() => {
    const threadId = this.threadId();
    return this.sending
      .snapshot()
      .messages.filter((row) => row.task.threadId === threadId);
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    const timer = setInterval(
      () => this.speedClock.set(performance.now()),
      1000,
    );
    destroyRef.onDestroy(() => {
      clearInterval(timer);
      for (const id of this.exitTimers.values()) clearTimeout(id);
      this.exitTimers.clear();
      this.flip.dispose();
    });

    const previews = new Map<string, { path: string; url: string }>();
    destroyRef.onDestroy(() => {
      for (const preview of previews.values()) URL.revokeObjectURL(preview.url);
      previews.clear();
    });

    effect(() => {
      const keep = new Set<string>();
      for (const { task } of this.uploadTasks()) {
        const item = task.item;
        const file =
          item.type === 'IMAGE'
            ? item.file
            : item.type === 'GALLERY'
              ? item.files.find((entry) => entry.intent === 'IMAGE')
              : undefined;
        if (!file) continue;
        const cid = task.clientMessageId;
        keep.add(cid);
        const previous = previews.get(cid);
        if (previous?.path === file.path) continue;
        if (previous) URL.revokeObjectURL(previous.url);
        previews.delete(cid);
        try {
          previews.set(cid, {
            path: file.path,
            url: URL.createObjectURL(this.browserFiles.resolve(file)),
          });
        } catch (error) {
          if (!(error instanceof SendAttachmentUnavailableError)) throw error;
        }
      }
      // Retain preview URLs briefly while a completed image row animates out.
      for (const cid of this.exitingHolds().keys()) keep.add(cid);
      for (const [cid, preview] of previews) {
        if (keep.has(cid)) continue;
        URL.revokeObjectURL(preview.url);
        previews.delete(cid);
      }
      this.previewUrls.set(
        new Map([...previews].map(([cid, preview]) => [cid, preview.url])),
      );
    });

    effect(() => {
      const active = this.uploads().filter(
        (task) => task.status === 'uploading' || task.status === 'queued',
      );
      const now = performance.now();
      this.speedMeter.retain(
        new Set(active.map((task) => task.clientMessageId)),
      );
      for (const task of active) {
        this.speedMeter.update(task.clientMessageId, task.loaded, now);
      }
      this.speedClock.set(now);
    });

    // Track disappearing rows to run exit animation before the below items slide up.
    effect(() => {
      const current = this.uploads();
      const currentIds = new Set(current.map((row) => row.clientMessageId));
      const reducedMotion =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

      if (!reducedMotion && this.previousLiveRows.length > 0) {
        const holds = new Map(untracked(this.exitingHolds));
        let changed = false;
        for (const [index, prev] of this.previousLiveRows.entries()) {
          const cid = prev.clientMessageId;
          if (currentIds.has(cid) || holds.has(cid)) continue;
          const dismissed = this.dismissedIds.delete(cid);
          const mode: 'complete' | 'dismiss' = dismissed
            ? 'dismiss'
            : 'complete';
          const snapshot: UploadPresentation =
            mode === 'complete'
              ? {
                  ...prev,
                  loaded: prev.size > 0 ? prev.size : 1,
                  size: prev.size > 0 ? prev.size : 1,
                  exiting: 'complete',
                }
              : { ...prev, exiting: 'dismiss' };
          holds.set(cid, { row: snapshot, index, mode });
          changed = true;
          const duration =
            mode === 'complete' ? COMPLETE_EXIT_MS : DISMISS_EXIT_MS;
          const handle = setTimeout(() => {
            this.exitTimers.delete(cid);
            this.exitingHolds.update((map) => {
              if (!map.has(cid)) return map;
              const next = new Map(map);
              next.delete(cid);
              return next;
            });
          }, duration);
          this.exitTimers.set(cid, handle);
        }
        if (changed) this.exitingHolds.set(holds);
      } else {
        for (const prev of this.previousLiveRows) {
          if (!currentIds.has(prev.clientMessageId)) {
            this.dismissedIds.delete(prev.clientMessageId);
          }
        }
      }

      // Clean arrival order for fully retired items.
      const keepIds = new Set([
        ...currentIds,
        ...untracked(this.exitingHolds).keys(),
      ]);
      for (const cid of this.arrivalOrder.keys()) {
        if (!keepIds.has(cid)) this.arrivalOrder.delete(cid);
      }
      this.previousLiveRows = current;
    });

    afterRenderEffect((onCleanup) => {
      const viewport = this.viewport();
      if (!viewport) return;
      const observer = new ResizeObserver(() => viewport.checkViewportSize());
      observer.observe(viewport.elementRef.nativeElement);
      onCleanup(() => observer.disconnect());
    });

    afterRenderEffect(() => {
      const rows = this.presentedRows();
      const viewport = this.viewport();
      viewport?.checkViewportSize();
      this.flip.sync(
        viewport?.elementRef.nativeElement,
        rows.map((row) => row.clientMessageId),
      );
    });
  }

  private orderFor(cid: string): number {
    let existing = this.arrivalOrder.get(cid);
    if (existing === undefined) {
      existing = ++this.nextArrivalOrder;
      this.arrivalOrder.set(cid, existing);
    }
    return existing;
  }

  readonly uploads = computed<UploadPresentation[]>(() => {
    const threadId = this.threadId();
    const attachmentRows = this.uploadTasks().flatMap(
      ({ task, execution }): UploadPresentation[] => {
        if (task.threadId !== threadId || execution.kind !== 'attachment')
          return [];
        const item = task.item;
        const files =
          item.type === 'GALLERY'
            ? item.files
            : 'file' in item
              ? [item.file]
              : [];
        const firstFile = files[0]?.name ?? 'attachment';
        const name =
          files.length > 1
            ? (this.transloco.translate('transfer.albumFiles', {
                name: firstFile,
                more: files.length - 1,
                total: files.length,
              }) ?? firstFile)
            : firstFile;
        const failure =
          execution.failure === null
            ? null
            : execution.failure.kind === 'attachment-unavailable'
              ? (this.transloco.translate('transfer.attachmentUnavailable') ??
                null)
              : execution.failure.kind === 'size-limit'
                ? (this.transloco.translate('transfer.attachmentTooLarge', {
                    limit: execution.failure.limit,
                  }) ?? null)
                : execution.failure.kind === 'transport'
                  ? execution.failure.message
                  : (this.transloco.translate('transfer.uploadFailed') ?? null);
        const isFailed = execution.phase !== 'sending';
        return [
          {
            clientMessageId: task.clientMessageId,
            kind: 'attachment',
            name,
            primaryFileName: firstFile,
            fileCount: files.length,
            size: execution.total,
            loaded: execution.loaded,
            startedAt: execution.startedAt,
            order: this.orderFor(task.clientMessageId),
            failure,
            status: isFailed
              ? 'failed'
              : execution.loaded > 0
                ? 'uploading'
                : 'queued',
          },
        ];
      },
    );

    const sortedAttachments = this.sortRows(attachmentRows);
    // Promote the first non-failed attachment to 'uploading' if none has transmitted bytes yet
    // (the active head of the thread's FIFO upload queue).
    if (!sortedAttachments.some((row) => row.status === 'uploading')) {
      const firstQueued = sortedAttachments.findIndex(
        (row) => row.status === 'queued',
      );
      if (firstQueued >= 0) {
        sortedAttachments[firstQueued] = {
          ...sortedAttachments[firstQueued],
          status: 'uploading',
        };
      }
    }
    return sortedAttachments;
  });

  readonly messageRows = computed<UploadPresentation[]>(() =>
    this.messages().map((row) => {
      const cid = row.task.clientMessageId;
      const isFailed = row.execution.phase === 'failed';
      return {
        clientMessageId: cid,
        kind: 'message' as const,
        name: this.messagePreview(row),
        primaryFileName: '',
        fileCount: 0,
        size: 0,
        loaded: 0,
        startedAt: 0,
        order: this.orderFor(cid),
        status: isFailed ? ('failed' as const) : ('uploading' as const),
        failure: isFailed
          ? this.transloco.translate('transfer.messageFailed')
          : null,
      };
    }),
  );

  readonly allLiveRows = computed<UploadPresentation[]>(() =>
    this.sortRows([...this.messageRows(), ...this.uploads()]),
  );

  readonly presentedRows = computed<readonly UploadPresentation[]>(() => {
    const live = [...this.allLiveRows()];
    const holds = this.exitingHolds();
    if (holds.size === 0) return live;
    for (const { row, index } of [...holds.values()].sort(
      (a, b) => a.index - b.index,
    )) {
      if (live.some((item) => item.clientMessageId === row.clientMessageId))
        continue;
      live.splice(Math.min(index, live.length), 0, row);
    }
    return live;
  });

  readonly failedCount = computed(
    () => this.allLiveRows().filter((row) => row.status === 'failed').length,
  );

  readonly remainingCount = computed(
    () => this.allLiveRows().filter((row) => row.status !== 'failed').length,
  );

  readonly taskCount = computed(() => this.allLiveRows().length);

  readonly totalSpeedText = computed(() => {
    const now = this.speedClock();
    let sum = 0;
    for (const row of this.uploads()) {
      if (row.status === 'uploading') {
        sum += this.speedMeter.read(row.clientMessageId, now);
      }
    }
    return sum > 0 ? `${formatBytes(sum)}/s` : '';
  });

  readonly trackRow = (_index: number, row: UploadPresentation): string =>
    row.clientMessageId;

  private sortRows(rows: readonly UploadPresentation[]): UploadPresentation[] {
    const bucket = (row: UploadPresentation): number => {
      if (row.status === 'failed') return 0;
      if (row.status === 'uploading') return 1;
      return 2;
    };
    return [...rows].sort((a, b) => {
      const diff = bucket(a) - bucket(b);
      if (diff !== 0) return diff;
      return a.order - b.order;
    });
  }

  speedValue(task: UploadPresentation): number {
    if (task.status !== 'uploading') return 0;
    return this.speedMeter.read(task.clientMessageId, this.speedClock());
  }

  speedText(task: UploadPresentation): string {
    const bytesPerSec = this.speedValue(task);
    return `${formatBytes(bytesPerSec) || '0 B'}/s`;
  }

  async actOnMessage(
    cid: string,
    operation: 'cancel' | 'retry',
  ): Promise<void> {
    if (this.messageActionPending().has(cid)) return;
    if (operation === 'cancel') this.dismissedIds.add(cid);
    this.messageActionPending.update((ids) => new Set(ids).add(cid));
    this.messageActionFailed.update((ids) => {
      const next = new Set(ids);
      next.delete(cid);
      return next;
    });
    try {
      await this.messageActions()[operation](cid);
    } catch {
      this.dismissedIds.delete(cid);
      this.messageActionFailed.update((ids) => new Set(ids).add(cid));
    } finally {
      this.messageActionPending.update((ids) => {
        const next = new Set(ids);
        next.delete(cid);
        return next;
      });
    }
  }

  previewUrl(clientMessageId: string): string | undefined {
    return this.previewUrls().get(clientMessageId);
  }

  messagePreview(row: SendingTask): string {
    const item = row.task.item;
    switch (item.type) {
      case 'PURE_TEXT':
        return parseTextMessageContent(item.content)?.text ?? item.content;
      case 'CONTACT_CARD':
        return item.target.account;
      case 'LINK':
        return this.transloco.translate('transfer.linkTaskPreview') ?? '';
      case 'FORWARD':
        return (
          this.transloco.translate('transfer.forwardTaskPreview', {
            count: item.sourceMessages.length,
          }) ?? ''
        );
      default:
        return '';
    }
  }

  close(): void {
    this.dialogRef.close();
  }

  async cancel(task: UploadPresentation): Promise<void> {
    if (task.kind === 'message') {
      await this.actOnMessage(task.clientMessageId, 'cancel');
      return;
    }
    const cid = task.clientMessageId;
    if (this.messageActionPending().has(cid)) return;
    this.dismissedIds.add(cid);
    this.messageActionPending.update((ids) => new Set(ids).add(cid));
    this.messageActionFailed.update((ids) => {
      const next = new Set(ids);
      next.delete(cid);
      return next;
    });
    try {
      await this.transfers.discard(cid);
    } catch {
      this.dismissedIds.delete(cid);
      this.messageActionFailed.update((ids) => new Set(ids).add(cid));
    } finally {
      this.messageActionPending.update((ids) => {
        const next = new Set(ids);
        next.delete(cid);
        return next;
      });
    }
  }

  retry(task: UploadPresentation): void {
    void this.actOnMessage(task.clientMessageId, 'retry');
  }

  async retryAllFailed(): Promise<void> {
    const failed = this.allLiveRows().filter((row) => row.status === 'failed');
    for (const row of failed) {
      await this.actOnMessage(row.clientMessageId, 'retry');
    }
  }

  canSendCompleted(task: UploadPresentation): boolean {
    return (
      task.kind === 'attachment' &&
      this.transfers.canSendCompleted(task.clientMessageId)
    );
  }

  async sendCompleted(task: UploadPresentation): Promise<void> {
    const cid = task.clientMessageId;
    if (this.messageActionPending().has(cid)) return;
    this.messageActionPending.update((ids) => new Set(ids).add(cid));
    try {
      await this.transfers.sendCompleted(cid);
    } catch {
      this.messageActionFailed.update((ids) => new Set(ids).add(cid));
    } finally {
      this.messageActionPending.update((ids) => {
        const next = new Set(ids);
        next.delete(cid);
        return next;
      });
    }
  }

  progress(task: UploadPresentation): number {
    if (task.exiting === 'complete') return 100;
    return task.size > 0
      ? Math.min(100, Math.max(0, Math.round((task.loaded / task.size) * 100)))
      : 0;
  }

  isIndeterminate(task: UploadPresentation): boolean {
    if (task.exiting || task.status === 'failed') return false;
    if (task.kind === 'message') return true;
    return task.status === 'uploading' && task.size <= 0;
  }

  progressText(task: UploadPresentation): string {
    const loaded = formatBytes(Math.min(task.loaded, task.size)) || '0 B';
    const size = task.size > 0 ? formatBytes(task.size) : '';
    return size ? `${loaded} / ${size}` : loaded;
  }

  subtitleText(task: UploadPresentation): string {
    if (this.messageActionFailed().has(task.clientMessageId)) {
      return this.transloco.translate('transfer.taskActionFailed') ?? '';
    }
    if (task.exiting === 'complete') {
      const size = task.size > 0 ? ` · ${formatBytes(task.size)}` : '';
      return `${this.transloco.translate('transfer.uploadingDone') ?? ''}${size}`;
    }
    if (task.status === 'failed') {
      const reason =
        task.failure ||
        this.transloco.translate('transfer.uploadFailed') ||
        '';
      if (task.kind === 'attachment' && task.loaded > 0 && task.size > 0) {
        return `${reason} · ${this.progressText(task)}`;
      }
      return reason;
    }
    if (task.kind === 'message') {
      return this.transloco.translate('transfer.messageSending') ?? '';
    }
    if (task.status === 'queued') {
      const size = task.size > 0 ? ` · ${formatBytes(task.size)}` : '';
      return `${this.transloco.translate('transfer.queued') ?? ''}${size}`;
    }
    return `${this.progressText(task)} · ${this.speedText(task)}`;
  }

  ext(name: string): string {
    return fileExt(name);
  }

  category(name: string): FileCategory {
    return categorizeFilename(name);
  }
}
