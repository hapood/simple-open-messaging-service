import { CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import { provideHttpClient } from '@angular/common/http';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatProgressBar } from '@angular/material/progress-bar';
import { By } from '@angular/platform-browser';
import { provideTransloco } from '@jsverse/transloco';
import { of } from 'rxjs';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { DIALOG_REF } from '../../services/dialog-lifecycle';
import { MediaTransferService } from '../../services/media-transfer.service';
import { MsgService } from '../../services/message.service';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { ThreadRepository } from '../../services/thread-store.service';
import { ClientStorage } from '../../services/client-storage';
import { WebsocketService } from '../../services/websocket.service';

import { UploadDetailDialogComponent } from './upload-detail-dialog.component';

describe('UploadDetailDialogComponent task subscriptions', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [UploadDetailDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        { provide: ThreadRepository, useValue: { items: signal([]) } },
        { provide: WebsocketService, useValue: { state: signal('open') } },
        {
          provide: MsgService,
          useValue: { cancelUploadBatch: () => of({ code: 0 }) },
        },
        {
          provide: ClientStorage,
          useValue: {
            enqueuePendingSend: vi.fn(async () => undefined),
            pendingSend: vi.fn(async () => null),
            removePendingSend: vi.fn(async () => undefined),
          },
        },
        { provide: DIALOG_REF, useValue: { close: vi.fn() } },
      ],
    });
  });

  async function enqueue(cid: string, threadId: number) {
    const outbox = TestBed.inject(ThreadSendOutbox);
    await outbox.enqueue({
      clientMessageId: cid,
      threadId,
      item: {
        type: 'FILE',
        file: {
          path: cid,
          partId: cid,
          name: `${cid}.txt`,
          mimeType: 'text/plain',
          size: 100,
        },
      },
    });
    TestBed.inject(MediaTransferService).start(cid, 100);
    return outbox;
  }

  async function settleViewport(
    fixture: ReturnType<
      typeof TestBed.createComponent<UploadDetailDialogComponent>
    >,
  ) {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function createSizedFixture(threadId = 10) {
    const fixture = TestBed.createComponent(UploadDetailDialogComponent);
    (fixture.nativeElement as HTMLElement).style.display = 'block';
    (fixture.nativeElement as HTMLElement).style.height = '480px';
    fixture.componentRef.setInput('threadId', threadId);
    fixture.detectChanges();
    return fixture;
  }

  it('receives snapshots, progress deltas and removal for the selected thread', async () => {
    const outbox = await enqueue('first', 10);
    await enqueue('second', 20);
    const fixture = createSizedFixture(10);
    await fixture.whenStable();
    expect(
      fixture.componentInstance.uploads().map((row) => row.clientMessageId),
    ).toEqual(['first']);
    TestBed.inject(MediaTransferService).progress('first', 42, 100);
    await fixture.whenStable();
    expect(fixture.componentInstance.uploads()[0].loaded).toBe(42);
    fixture.componentRef.setInput('threadId', 20);
    await fixture.whenStable();
    expect(
      fixture.componentInstance.uploads().map((row) => row.clientMessageId),
    ).toEqual(['second']);
    TestBed.inject(MediaTransferService).progress('first', 90, 100);
    await fixture.whenStable();
    expect(fixture.componentInstance.uploads()[0].clientMessageId).toBe(
      'second',
    );
    await outbox.remove('second');
    await fixture.whenStable();
    expect(fixture.componentInstance.uploads()).toEqual([]);
    fixture.destroy();
    expect(TestBed.inject(MediaTransferService).isUploading('first')).toBe(
      true,
    );
  });

  it('pins failed tasks to the top, reports failed/remaining counts, and preserves MatProgressBar progress', async () => {
    const outbox = await enqueue('first', 10);
    await enqueue('second', 10);
    await enqueue('third', 10);
    const fixture = createSizedFixture(10);
    await fixture.whenStable();

    TestBed.inject(MediaTransferService).progress('first', 40, 100);
    TestBed.inject(MediaTransferService).progress('third', 73, 100);
    outbox.failUpload('third', {
      kind: 'transport',
      message: 'connection lost',
    });
    fixture.detectChanges();
    await fixture.whenStable();

    const ordered = fixture.componentInstance
      .uploads()
      .map((row) => row.clientMessageId);
    expect(ordered).toEqual(['third', 'first', 'second']);
    expect(fixture.componentInstance.failedCount()).toBe(1);
    expect(fixture.componentInstance.remainingCount()).toBe(2);
    expect(fixture.componentInstance.uploads()[0]).toMatchObject({
      loaded: 73,
      status: 'failed',
      failure: 'connection lost',
    });

    const viewport = fixture.debugElement.query(
      By.directive(CdkVirtualScrollViewport),
    );
    expect(viewport).not.toBeNull();
    await settleViewport(fixture);

    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'connection lost',
    );
    const bars = fixture.debugElement.queryAll(By.directive(MatProgressBar));
    expect(bars.length).toBeGreaterThanOrEqual(1);
    expect((bars[0].componentInstance as MatProgressBar).value).toBe(73);
  });

  it('coalesces actions and permits retry after an operation error', async () => {
    const fixture = createSizedFixture(10);
    let reject!: (error: Error) => void;
    const cancel = vi.fn(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const retry = vi.fn(async () => undefined);
    fixture.componentRef.setInput('messageActions', { cancel, retry });
    const panel = fixture.componentInstance;
    const first = panel.actOnMessage('cid', 'cancel');
    await panel.actOnMessage('cid', 'cancel');
    expect(cancel).toHaveBeenCalledTimes(1);
    reject(new Error('offline'));
    await first;
    expect(panel.messageActionFailed().has('cid')).toBe(true);
    await panel.actOnMessage('cid', 'retry');
    expect(retry).toHaveBeenCalledWith('cid');
    expect(panel.messageActionFailed().has('cid')).toBe(false);
  });
});
