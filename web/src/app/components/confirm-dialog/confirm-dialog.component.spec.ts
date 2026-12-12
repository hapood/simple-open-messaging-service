import { TestBed } from '@angular/core/testing';
import { DIALOG_REF } from '../../services/dialog-lifecycle';
import { ConfirmDialogComponent } from './confirm-dialog.component';

describe('ConfirmDialog result contract', () => {
  function setup() {
    const closeDialog = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_REF, useValue: { close: closeDialog } },
      ],
    });
    TestBed.overrideComponent(ConfirmDialogComponent, {
      set: { template: '', imports: [] },
    });
    const fixture = TestBed.createComponent(ConfirmDialogComponent);
    fixture.componentRef.setInput('messageKey', 'common.confirm');
    return { fixture, closeDialog };
  }

  it('returns an object with unchecked state without a checkbox', () => {
    const { fixture, closeDialog } = setup();
    fixture.componentInstance.confirm();
    expect(closeDialog).toHaveBeenCalledWith({
      action: 'confirm',
      checked: false,
    });
  });

  it.each([false, true])(
    'returns the checkbox state %s on confirmation',
    (checked) => {
      const { fixture, closeDialog } = setup();
      fixture.componentRef.setInput('checkboxKey', 'downloadTasks.deleteFiles');
      fixture.componentInstance.checked.set(checked);
      fixture.componentInstance.confirm();
      expect(closeDialog).toHaveBeenCalledWith({ action: 'confirm', checked });
    },
  );

  it('distinguishes the secondary choice from dismissal', () => {
    const { fixture, closeDialog } = setup();
    fixture.componentInstance.cancel();
    expect(closeDialog).toHaveBeenCalledWith({ action: 'secondary' });
  });
});
