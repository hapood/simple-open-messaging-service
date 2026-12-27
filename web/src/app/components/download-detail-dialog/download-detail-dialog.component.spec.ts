import { CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import { TestBed } from '@angular/core/testing';
import { MatProgressBar } from '@angular/material/progress-bar';
import { By } from '@angular/platform-browser';
import { provideTransloco } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { PopupType } from '../../services/dialog-contracts';
import { DialogRef } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import { DownloadService } from '../../services/download.service';
import type {
  DownloadTask,
  DownloadTaskEvent,
} from '../../services/download/download.contract';
import { ToastService } from '../../services/toast.service';
import { DownloadDetailDialogComponent } from './download-detail-dialog.component';

describe('account download panel', () => {
  function setup() {
    const events = new Subject<DownloadTaskEvent>();
    const service = {
      watchAll: () => events,
      cancel: vi.fn(),
      dismiss: vi.fn(async (): Promise<void> => undefined),
      retry: vi.fn(async (): Promise<void> => undefined),
      open: vi.fn(async (): Promise<void> => undefined),
      clearHistory: vi.fn(async (): Promise<void> => undefined),
    };
    const closeDialog = vi.fn();
    const popupDlg = vi.fn();
    const toast = { info: vi.fn(), warn: vi.fn() };
    TestBed.configureTestingModule({
      imports: [DownloadDetailDialogComponent],
      providers: [
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        { provide: DownloadService, useValue: service },
        { provide: DialogService, useValue: { popupDlg } },
        { provide: DialogRef, useValue: { close: closeDialog } },
        { provide: ToastService, useValue: toast },
      ],
    });
    const fixture = TestBed.createComponent(DownloadDetailDialogComponent);
    (fixture.nativeElement as HTMLElement).style.display = 'block';
    (fixture.nativeElement as HTMLElement).style.height = '480px';
    fixture.detectChanges();
    return { fixture, events, service, closeDialog, popupDlg, toast };
  }

  async function flushViewport(
    fixture: ReturnType<
      typeof TestBed.createComponent<DownloadDetailDialogComponent>
    >,
  ) {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const viewport = fixture.debugElement.query(
      By.directive(CdkVirtualScrollViewport),
    );
    viewport?.injector.get(CdkVirtualScrollViewport).checkViewportSize();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function task(id: string, threadId: number): DownloadTask {
    return {
      id,
      request: {
        threadId,
        path: '/file',
        filename: `${id}.pdf`,
        mimeType: 'application/pdf',
      },
      loaded: 3,
      total: 10,
      phase: 'downloading',
      error: null,
    };
  }

  it('merges tasks across conversations, orders failed first, and removes rows cleanly', async () => {
    const { fixture, events } = setup();
    events.next({
      type: 'snapshot',
      tasks: [task('first', 1), task('second', 2)],
    });
    await flushViewport(fixture);
    expect(
      fixture.nativeElement.querySelectorAll('[data-transfer-id]'),
    ).toHaveLength(2);

    events.next({
      type: 'upsert',
      task: { ...task('second', 2), phase: 'failed', error: 'disk full' },
    });
    await flushViewport(fixture);
    expect(
      fixture.componentInstance.sortedRows().map((row) => row.task.id),
    ).toEqual(['second', 'first']);
    expect(fixture.nativeElement.textContent).toContain('disk full');

    events.next({ type: 'remove', id: 'first' });
    await new Promise((resolve) => setTimeout(resolve, 220));
    await flushViewport(fixture);
    expect(
      fixture.nativeElement.querySelectorAll('[data-transfer-id]'),
    ).toHaveLength(1);
    fixture.destroy();
    expect(events.observed).toBe(false);
  });

  it('uses an indeterminate MatProgressBar when the server has not supplied a total', async () => {
    const { fixture, events } = setup();
    events.next({
      type: 'snapshot',
      tasks: [{ ...task('unknown', 1), total: null }],
    });
    await flushViewport(fixture);
    const progress = fixture.debugElement.query(By.directive(MatProgressBar))
      .componentInstance as MatProgressBar;
    expect(progress.mode).toBe('indeterminate');
    events.next({
      type: 'upsert',
      task: { ...task('unknown', 1), loaded: 4, total: 10 },
    });
    await flushViewport(fixture);
    const known = fixture.debugElement.query(By.directive(MatProgressBar))
      .componentInstance as MatProgressBar;
    expect(known.mode).toBe('determinate');
    expect(known.value).toBe(40);
  });

  it('keeps known zero-byte tasks determinate without division by zero and hides bars once completed', async () => {
    const { fixture, events } = setup();
    events.next({
      type: 'snapshot',
      tasks: [
        { ...task('empty', 1), loaded: 0, total: 0, phase: 'downloading' },
      ],
    });
    await flushViewport(fixture);
    const progress = fixture.debugElement.query(By.directive(MatProgressBar))
      .componentInstance as MatProgressBar;
    expect(progress.mode).toBe('determinate');
    expect(progress.value).toBe(0);
    expect(
      fixture.componentInstance.percentage({
        ...task('empty', 1),
        loaded: 0,
        total: 0,
        phase: 'completed',
      }),
    ).toBe(100);

    events.next({
      type: 'upsert',
      task: { ...task('empty', 1), loaded: 0, total: 0, phase: 'completed' },
    });
    await flushViewport(fixture);
    expect(fixture.debugElement.query(By.directive(MatProgressBar))).toBeNull();
  });

  it('opens completed downloads on tap and confirms optional file deletion on remove', async () => {
    const { fixture, events, service, popupDlg, toast } = setup();
    const saved: DownloadTask = {
      ...task('report', 1),
      loaded: 10,
      total: 10,
      phase: 'completed',
      destination: 'content://media/external/downloads/42',
    };
    events.next({ type: 'snapshot', tasks: [saved] });
    await flushViewport(fixture);

    const row = fixture.nativeElement.querySelector(
      '[data-transfer-id="report"]',
    ) as HTMLElement;
    row.click();
    await fixture.whenStable();
    expect(service.open).toHaveBeenCalledWith('report');

    service.open.mockRejectedValueOnce(new Error('saved file not found'));
    await fixture.componentInstance.openCompleted(saved);
    expect(toast.warn).toHaveBeenCalled();

    fixture.componentInstance.confirmRemoveCompleted(saved);
    expect(popupDlg).toHaveBeenCalledWith(
      PopupType.DOWNLOAD_DELETE,
      expect.objectContaining({
        checkboxKey: 'downloadTasks.deleteSingleFile',
        checkedConfirmKey: 'downloadTasks.deleteAction',
      }),
      expect.any(Function),
    );
    const callback = popupDlg.mock.calls[0][2];
    callback(undefined);
    expect(service.dismiss).not.toHaveBeenCalled();
    callback({ deleteFiles: true });
    expect(service.dismiss).toHaveBeenCalledWith('report', true);
  });

  it('uses ordinary confirmation when clearing failed downloads', () => {
    const { fixture, events, service, popupDlg } = setup();
    events.next({
      type: 'snapshot',
      tasks: [{ ...task('failed', 1), phase: 'failed' }],
    });
    fixture.componentInstance.confirmClear();
    const [type, inputs, callback] = popupDlg.mock.calls[0];
    expect(type).toBe(PopupType.CONFIRM);
    expect(inputs.secondaryKey).toBe('common.cancel');
    expect(inputs).not.toHaveProperty('checkboxKey');
    callback(undefined);
    callback({ action: 'secondary' });
    expect(service.clearHistory).not.toHaveBeenCalled();
    callback({ action: 'confirm' });
    expect(service.clearHistory).toHaveBeenCalledWith(false);
  });

  it('counts only saved files and allows clearing history without deleting them', () => {
    const { fixture, events, service, popupDlg } = setup();
    events.next({
      type: 'snapshot',
      tasks: [
        { ...task('saved', 1), phase: 'completed', destination: '/saved' },
        { ...task('other', 1), phase: 'completed' },
      ],
    });
    fixture.componentInstance.confirmClear();
    const [type, inputs, callback] = popupDlg.mock.calls[0];
    expect(type).toBe(PopupType.DOWNLOAD_DELETE);
    expect(inputs.messageParams).toEqual({ count: 1 });
    expect(inputs.checkboxKey).toBe('downloadTasks.deleteFilesCount');
    callback(undefined);
    expect(service.clearHistory).not.toHaveBeenCalled();
    callback({ deleteFiles: false });
    expect(service.clearHistory).toHaveBeenCalledWith(false);
  });

  it('delegates actions and suppresses duplicate retries', async () => {
    const { fixture, service, closeDialog } = setup();
    let finish!: () => void;
    service.retry.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const panel = fixture.componentInstance;
    const running = panel.retry('task');
    await panel.retry('task');
    expect(service.retry).toHaveBeenCalledOnce();
    finish();
    await running;
    expect(panel.busy().size).toBe(0);
    panel.cancel('task');
    panel.dismiss('task');
    panel.close();
    expect(service.cancel).toHaveBeenCalledWith('task');
    expect(service.dismiss).toHaveBeenCalledWith('task', false);
    expect(closeDialog).toHaveBeenCalledWith();
  });
});
