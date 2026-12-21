import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { DialogService } from '../../services/dialog.service';
import { DownloadService } from '../../services/download.service';
import type { DownloadTaskEvent } from '../../services/download/download.contract';

import { DownloadButtonComponent } from './download-button.component';

describe('managed download entry', () => {
  function setup(managedTasks = false) {
    const events = new Subject<DownloadTaskEvent>();
    const openDownloads = vi.fn();
    TestBed.configureTestingModule({
      imports: [DownloadButtonComponent],
      providers: [
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        { provide: DownloadService, useValue: { managedTasks, watchAll: () => events } },
        { provide: DialogService, useValue: { openDownloads } },
      ],
    });
    const fixture = TestBed.createComponent(DownloadButtonComponent);
    fixture.detectChanges();
    return { fixture, events, openDownloads };
  }

  it('does not render an entry when the adapter does not manage tasks', () => {
    const { fixture, openDownloads } = setup();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
    fixture.componentInstance.open();
    expect(openDownloads).not.toHaveBeenCalled();
  });

  it('animates only active downloads and opens the account-wide panel', () => {
    const { fixture, events, openDownloads } = setup(true);
    const task = {
      id: 'download',
      request: {
        threadId: 20,
        path: '/file',
        filename: 'file',
        mimeType: 'application/octet-stream',
      },
      loaded: 1,
      total: 10,
      phase: 'downloading' as const,
      error: null,
    };
    events.next({ type: 'snapshot', tasks: [task] });
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector(
      'button',
    ) as HTMLButtonElement;
    expect(button.classList.contains('downloading')).toBe(true);
    button.click();
    expect(openDownloads).toHaveBeenCalledOnce();
    events.next({ type: 'upsert', task: { ...task, phase: 'saving' } });
    fixture.detectChanges();
    expect(button.classList.contains('downloading')).toBe(false);
  });
});
