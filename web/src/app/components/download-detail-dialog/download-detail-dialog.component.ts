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
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatRippleModule } from '@angular/material/core';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { scan } from 'rxjs';
import { PopupType } from '../../services/dialog-contracts';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { DialogService } from '../../services/dialog.service';
import { DownloadService } from '../../services/download.service';
import {
  reduceDownloadTasks,
  type DownloadTask,
} from '../../services/download/download.contract';
import { ToastService } from '../../services/toast.service';
import { AppIconType } from '../icon/model';
import {
  categorize,
  categorizeFilename,
  fileExt,
  formatBytes,
  type FileCategory,
} from '../message-cards/file-meta.util';
import { PageHeaderComponent } from '../page-header/page-header.component';
import { TransferListFlipAnimator } from '../upload-detail-dialog/transfer-list-flip';
import { TransferSpeedMeter } from '../upload-detail-dialog/transfer-speed-meter';
import { TRANSFER_ROW_HEIGHT } from '../upload-detail-dialog/upload-detail-dialog.component';

const DISMISS_EXIT_MS = 180;

export interface DownloadPresentation {
  readonly task: DownloadTask;
  readonly order: number;
  readonly completedAtOrder: number;
  readonly exiting?: 'dismiss';
}

interface ExitingDownloadHold {
  readonly row: DownloadPresentation;
  readonly index: number;
}

@Component({
  selector: 'app-download-detail-dialog',
  standalone: true,
  imports: [
    TranslocoPipe,
    PageHeaderComponent,
    MatButtonModule,
    MatRippleModule,
    MatProgressBarModule,
    CdkVirtualScrollViewport,
    CdkVirtualForOf,
    CdkFixedSizeVirtualScroll,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './download-detail-dialog.component.html',
  styleUrl: './download-detail-dialog.component.scss',
})
export class DownloadDetailDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'adaptive',
    width: 560,
    height: 640,
    singleton: true,
  };

  private readonly dialogRef = inject(DialogRef);

  requestBack(): void { this.close(); }

  readonly rowHeight = TRANSFER_ROW_HEIGHT;
  private readonly route = inject(DialogService);
  private readonly downloads = inject(DownloadService);
  private readonly transloco = inject(TranslocoService);
  private readonly toast = inject(ToastService, { optional: true });
  private readonly viewport = viewChild(CdkVirtualScrollViewport);
  private readonly flip = new TransferListFlipAnimator();
  private readonly speedMeter = new TransferSpeedMeter();
  private readonly speedClock = signal(performance.now());

  private nextOrder = 0;
  private readonly arrivalOrder = new Map<string, number>();
  private readonly completionOrder = new Map<string, number>();
  private readonly exitingHolds = signal<
    ReadonlyMap<string, ExitingDownloadHold>
  >(new Map());
  private readonly exitTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private previousLiveRows: readonly DownloadPresentation[] = [];

  readonly busy = signal<ReadonlySet<string>>(new Set());
  readonly tasks = toSignal(
    this.downloads
      .watchAll()
      .pipe(scan(reduceDownloadTasks, [] as readonly DownloadTask[])),
    { initialValue: [] as readonly DownloadTask[] },
  );

  constructor() {
    const destroyRef = inject(DestroyRef);
    const timer = setInterval(
      () => this.speedClock.set(performance.now()),
      1000,
    );
    destroyRef.onDestroy(() => {
      clearInterval(timer);
      for (const handle of this.exitTimers.values()) clearTimeout(handle);
      this.exitTimers.clear();
      this.flip.dispose();
    });

    effect(() => {
      const active = this.tasks().filter(
        (task) => task.phase === 'downloading' || task.phase === 'saving',
      );
      const now = performance.now();
      this.speedMeter.retain(new Set(active.map((task) => task.id)));
      for (const task of active) {
        this.speedMeter.update(task.id, task.loaded, now);
      }
      this.speedClock.set(now);
    });

    effect(() => {
      const current = this.sortedRows();
      const currentIds = new Set(current.map((row) => row.task.id));
      const reducedMotion =
        typeof window !== 'undefined' &&
        Boolean(
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
        );

      if (!reducedMotion && this.previousLiveRows.length > 0) {
        const holds = new Map(untracked(this.exitingHolds));
        let changed = false;
        for (const [index, prev] of this.previousLiveRows.entries()) {
          const id = prev.task.id;
          if (currentIds.has(id) || holds.has(id)) continue;
          holds.set(id, { row: { ...prev, exiting: 'dismiss' }, index });
          changed = true;
          const handle = setTimeout(() => {
            this.exitTimers.delete(id);
            this.exitingHolds.update((map) => {
              if (!map.has(id)) return map;
              const next = new Map(map);
              next.delete(id);
              return next;
            });
          }, DISMISS_EXIT_MS);
          this.exitTimers.set(id, handle);
        }
        if (changed) this.exitingHolds.set(holds);
      }

      const keep = new Set([
        ...currentIds,
        ...untracked(this.exitingHolds).keys(),
      ]);
      for (const id of this.arrivalOrder.keys()) {
        if (!keep.has(id)) {
          this.arrivalOrder.delete(id);
          this.completionOrder.delete(id);
        }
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
        rows.map((row) => row.task.id),
      );
    });
  }

  private orderFor(task: DownloadTask): {
    order: number;
    completedAtOrder: number;
  } {
    let order = this.arrivalOrder.get(task.id);
    if (order === undefined) {
      order = ++this.nextOrder;
      this.arrivalOrder.set(task.id, order);
    }
    if (task.phase === 'completed') {
      let completedAtOrder = this.completionOrder.get(task.id);
      if (completedAtOrder === undefined) {
        completedAtOrder = ++this.nextOrder;
        this.completionOrder.set(task.id, completedAtOrder);
      }
      return { order, completedAtOrder };
    }
    this.completionOrder.delete(task.id);
    return { order, completedAtOrder: 0 };
  }

  readonly sortedRows = computed<DownloadPresentation[]>(() => {
    const mapped = this.tasks().map((task) => {
      const { order, completedAtOrder } = this.orderFor(task);
      return { task, order, completedAtOrder };
    });

    const bucket = (phase: DownloadTask['phase']): number => {
      if (phase === 'failed') return 0;
      if (phase === 'downloading' || phase === 'saving') return 1;
      return 2;
    };

    return [...mapped].sort((a, b) => {
      const diff = bucket(a.task.phase) - bucket(b.task.phase);
      if (diff !== 0) return diff;
      // Newest completed downloads sit at the top of the saved history section.
      if (a.task.phase === 'completed' && b.task.phase === 'completed') {
        return b.completedAtOrder - a.completedAtOrder;
      }
      return a.order - b.order;
    });
  });

  readonly presentedRows = computed<readonly DownloadPresentation[]>(() => {
    const live = [...this.sortedRows()];
    const holds = this.exitingHolds();
    if (holds.size === 0) return live;
    for (const { row, index } of [...holds.values()].sort(
      (a, b) => a.index - b.index,
    )) {
      if (live.some((item) => item.task.id === row.task.id)) continue;
      live.splice(Math.min(index, live.length), 0, row);
    }
    return live;
  });

  readonly failedCount = computed(
    () => this.tasks().filter((task) => task.phase === 'failed').length,
  );

  readonly activeCount = computed(
    () =>
      this.tasks().filter(
        (task) => task.phase === 'downloading' || task.phase === 'saving',
      ).length,
  );

  readonly completedCount = computed(
    () => this.tasks().filter((task) => task.phase === 'completed').length,
  );

  readonly totalSpeedText = computed(() => {
    const now = this.speedClock();
    let sum = 0;
    for (const task of this.tasks()) {
      if (task.phase === 'downloading') {
        sum += this.speedMeter.read(task.id, now);
      }
    }
    return sum > 0 ? `${formatBytes(sum)}/s` : '';
  });

  readonly trackRow = (_index: number, row: DownloadPresentation): string =>
    row.task.id;

  close(): void {
    this.dialogRef.close();
  }

  hasHistory(): boolean {
    return this.tasks().some(
      (task) => task.phase === 'completed' || task.phase === 'failed',
    );
  }

  confirmClear(): void {
    const completed = this.completedCount();
    const failed = this.failedCount();
    if (completed === 0 && failed === 0) return;

    const saved = this.tasks().filter(
      (task) => task.phase === 'completed' && task.destination,
    ).length;
    const copy = {
      titleKey: 'downloadTasks.clearHistory',
      messageKey: completed
        ? 'downloadTasks.clearHistoryConfirm'
        : 'downloadTasks.clearFailedConfirm',
      messageParams: { count: completed ? saved : failed },
      confirmKey: 'downloadTasks.clearHistoryAction',
    };
    if (saved > 0) {
      this.route.popupDlg(
        PopupType.DOWNLOAD_DELETE,
        {
          ...copy,
          checkboxKey: 'downloadTasks.deleteFilesCount',
          checkedConfirmKey: 'downloadTasks.clearAndDeleteAction',
        },
        (result) => {
          if (result) this.clearHistory(result.deleteFiles);
        },
      );
      return;
    }
    this.route.popupDlg(
      PopupType.CONFIRM,
      {
        ...copy,
        icon: AppIconType.TRASH,
        secondaryKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action === 'confirm') this.clearHistory(false);
      },
    );
  }

  private clearHistory(deleteFiles: boolean): void {
    void this.downloads.clearHistory(deleteFiles).then(() => {
      this.toast?.info(
        this.transloco.translate(
          deleteFiles
            ? 'downloadTasks.clearedWithFilesToast'
            : 'downloadTasks.clearedToast',
        ),
      );
    });
  }

  confirmRemoveCompleted(task: DownloadTask, event?: Event): void {
    event?.stopPropagation();
    if (this.busy().has(task.id)) return;
    if (task.phase !== 'completed') {
      this.dismiss(task.id);
      return;
    }
    const copy = {
      titleKey: 'downloadTasks.removeTitle',
      messageKey: 'downloadTasks.removeConfirm',
      messageParams: { name: task.request.filename },
      confirmKey: 'downloadTasks.removeAction',
    };
    if (!task.destination) {
      this.route.popupDlg(
        PopupType.CONFIRM,
        {
          ...copy,
          icon: AppIconType.TRASH,
          secondaryKey: 'common.cancel',
          danger: false,
        },
        (result) => {
          if (result?.action === 'confirm') this.dismiss(task.id, false);
        },
      );
      return;
    }
    this.route.popupDlg(
      PopupType.DOWNLOAD_DELETE,
      {
        ...copy,
        checkboxKey: 'downloadTasks.deleteSingleFile',
        checkedConfirmKey: 'downloadTasks.deleteAction',
      },
      (result) => {
        if (result) this.dismiss(task.id, result.deleteFiles);
      },
    );
  }

  canOpen(task: DownloadTask): boolean {
    return task.phase === 'completed';
  }

  async openCompleted(task: DownloadTask): Promise<void> {
    if (!this.canOpen(task) || this.busy().has(task.id)) return;
    this.busy.update((ids) => new Set([...ids, task.id]));
    try {
      await this.downloads.open(task.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const missing =
        message.includes('not found') || message.includes('unavailable');
      this.toast?.warn(
        this.transloco.translate(
          missing
            ? 'downloadTasks.openMissingToast'
            : 'downloadTasks.openFailedToast',
        ),
      );
    } finally {
      this.busy.update((ids) => {
        const next = new Set(ids);
        next.delete(task.id);
        return next;
      });
    }
  }

  onRowKeydown(event: KeyboardEvent, task: DownloadTask): void {
    if (!this.canOpen(task)) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void this.openCompleted(task);
    }
  }

  percentage(task: DownloadTask): number {
    if (task.total === null) return 0;
    if (task.total === 0) return task.phase === 'completed' ? 100 : 0;
    return Math.max(
      0,
      Math.min(100, Math.round((task.loaded / task.total) * 100)),
    );
  }

  isIndeterminate(task: DownloadTask): boolean {
    return (
      task.phase === 'saving' ||
      (task.phase === 'downloading' && task.total === null)
    );
  }

  speedText(task: DownloadTask): string {
    const speed =
      task.phase === 'downloading'
        ? this.speedMeter.read(task.id, this.speedClock())
        : 0;
    return `${formatBytes(speed) || '0 B'}/s`;
  }

  bytesText(task: DownloadTask): string {
    const loaded = formatBytes(Math.max(0, task.loaded)) || '0 B';
    if (task.total === null) {
      return `${loaded} / ${this.transloco.translate('downloadTasks.unknownSize') ?? ''}`;
    }
    const total = formatBytes(Math.max(0, task.total)) || '0 B';
    return `${loaded} / ${total}`;
  }

  subtitleText(task: DownloadTask): string {
    if (task.phase === 'failed') {
      const reason =
        task.error || this.transloco.translate('downloadTasks.failed') || '';
      if (task.loaded > 0) {
        return `${reason} · ${this.bytesText(task)}`;
      }
      return reason;
    }
    if (task.phase === 'completed') {
      const sizeBytes = task.total ?? task.loaded;
      const size = sizeBytes >= 0 ? formatBytes(sizeBytes) : '';
      const label = this.transloco.translate('downloadTasks.tapToOpen') ?? '';
      return size ? `${size} · ${label}` : label;
    }
    if (task.phase === 'saving') {
      return `${this.transloco.translate('downloadTasks.saving') ?? ''} · ${this.bytesText(task)}`;
    }
    return `${this.bytesText(task)} · ${this.speedText(task)}`;
  }

  category(task: DownloadTask): FileCategory {
    const byMime = categorize(task.request.mimeType);
    if (byMime !== 'unknown') return byMime;
    return categorizeFilename(task.request.filename);
  }

  ext(filename: string): string {
    return fileExt(filename);
  }

  cancel(id: string, event?: Event): void {
    event?.stopPropagation();
    this.downloads.cancel(id);
  }

  dismiss(id: string, deleteFile = false, event?: Event): void {
    event?.stopPropagation();
    void this.downloads.dismiss(id, deleteFile);
  }

  async retry(id: string, event?: Event): Promise<void> {
    event?.stopPropagation();
    if (this.busy().has(id)) return;
    this.busy.update((ids) => new Set([...ids, id]));
    try {
      await this.downloads.retry(id);
    } catch {
      /* The service publishes failure details in the task stream. */
    } finally {
      this.busy.update((ids) => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      });
    }
  }

  async retryAllFailed(): Promise<void> {
    const failed = this.tasks().filter((task) => task.phase === 'failed');
    for (const item of failed) {
      await this.retry(item.id);
    }
  }
}
