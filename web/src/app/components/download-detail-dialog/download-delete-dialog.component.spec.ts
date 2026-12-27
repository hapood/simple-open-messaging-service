import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { DialogRef } from '../../services/dialog-lifecycle';
import { DownloadDeleteDialogComponent } from './download-delete-dialog.component';

describe('DownloadDeleteDialogComponent', () => {
  function setup() {
    const close = vi.fn();
    TestBed.configureTestingModule({
      imports: [DownloadDeleteDialogComponent],
      providers: [
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        { provide: DialogRef, useValue: { close } },
      ],
    });
    const fixture = TestBed.createComponent(DownloadDeleteDialogComponent);
    const inputs = {
      titleKey: 'downloadTasks.removeTitle',
      messageKey: 'downloadTasks.removeConfirm',
      messageParams: { name: 'report.pdf' },
      confirmKey: 'downloadTasks.removeAction',
      checkboxKey: 'downloadTasks.deleteSingleFile',
      checkedConfirmKey: 'downloadTasks.deleteAction',
    };
    for (const [key, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(key, value);
    }
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const buttons = root.querySelectorAll<HTMLButtonElement>('.actions button');
    return { fixture, root, close, cancel: buttons[0], confirm: buttons[1] };
  }

  it('keeps the file by default', () => {
    const { root, confirm, close } = setup();
    expect(root.querySelector('.confirm.danger')).toBeNull();
    confirm.click();
    expect(close).toHaveBeenCalledWith({ deleteFiles: false });
  });

  it('marks deletion as dangerous only after explicit opt-in', () => {
    const { fixture, root, confirm, close } = setup();
    root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.confirm.danger')).not.toBeNull();
    confirm.click();
    expect(close).toHaveBeenCalledWith({ deleteFiles: true });
  });

  it('returns no decision on cancel or back', () => {
    const { fixture, cancel, close } = setup();
    cancel.click();
    fixture.componentInstance.requestBack();
    expect(close.mock.calls).toEqual([[], []]);
  });
});
