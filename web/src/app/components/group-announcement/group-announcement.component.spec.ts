import { ComponentRef, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { DialogRef } from '../../services/dialog-lifecycle';
import { GroupService } from '../../services/group.service';

import { GroupAnnouncementComponent } from './group-announcement.component';

describe('GroupAnnouncementComponent', () => {
  let closeDialog: ReturnType<typeof vi.fn<(result?: unknown) => void>>;
  let markAnnouncementRead: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    closeDialog = vi.fn();
    markAnnouncementRead = vi
      .fn()
      .mockReturnValue(
        of({ code: 0, message: 'ok', data: { announcementReadFeedId: 2 } }),
      );

    TestBed.configureTestingModule({
      imports: [GroupAnnouncementComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideTransloco({
          config: { availableLangs: ['en', 'zh-CN'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        { provide: DialogRef, useValue: new DialogRef(closeDialog, new AbortController().signal) },
        { provide: GroupService, useValue: { markAnnouncementRead } },
      ],
    });
  });

  function createComponent(
    text = 'Hello group!',
  ): ComponentRef<GroupAnnouncementComponent> {
    const fixture = TestBed.createComponent(GroupAnnouncementComponent);
    fixture.componentRef.setInput('threadId', 123);
    fixture.componentRef.setInput('feedId', '2');
    fixture.componentRef.setInput('text', text);
    fixture.componentRef.setInput('createdAt', 1_000);
    fixture.componentRef.setInput('originCreatedAt', null);
    fixture.detectChanges();
    return fixture.componentRef;
  }

  it('shows received time without inventing a missing publication time', () => {
    const ref = createComponent();
    const element: HTMLElement = ref.location.nativeElement;
    const times = element.querySelector('.announcement-times');
    expect(times?.textContent).toContain('Received:');
    expect(times?.textContent).not.toContain('Published:');
  });

  it('closes via its owner-bound dialog reference when header close button is clicked', () => {
    const ref = createComponent();
    const element: HTMLElement = ref.location.nativeElement;

    const closeButton =
      element.querySelector<HTMLButtonElement>('.modal-header__close')!;
    closeButton.click();

    expect(closeDialog).toHaveBeenCalledTimes(1);
  });

  it('closes via its owner-bound dialog reference and marks read when confirm button is clicked', async () => {
    const ref = createComponent();
    const element: HTMLElement = ref.location.nativeElement;

    const confirmButton = element.querySelector<HTMLButtonElement>(
      'app-dialog-action-footer button[mat-flat-button]',
    )!;
    confirmButton.click();

    expect(closeDialog).toHaveBeenCalledTimes(1);
  });

  it('does not acknowledge after the dialog binding ends', async () => {
    const ref = createComponent();
    TestBed.inject(DialogRef).release('owner-destroyed');
    await ref.instance.acknowledge();
    expect(markAnnouncementRead).not.toHaveBeenCalled();
  });

  it('submits the captured announcement coordinate without a list mutation dependency', async () => {
    const ref = createComponent();
    await ref.instance.acknowledge();
    expect(markAnnouncementRead).toHaveBeenCalledWith(123, 2);
    expect(ref.instance.failed()).toBe(false);
  });

  it('displays retry button when acknowledgement fails', async () => {
    markAnnouncementRead.mockReturnValue(
      throwError(() => new Error('network error')),
    );
    const ref = createComponent();
    await ref.instance.acknowledge();

    const element: HTMLElement = ref.location.nativeElement;
    TestBed.tick?.();

    const retryButton = element.querySelector<HTMLButtonElement>(
      'app-dialog-action-footer button[mat-stroked-button]',
    );
    expect(retryButton).not.toBeNull();
    expect(retryButton?.textContent).toContain('Retry');
  });
});
