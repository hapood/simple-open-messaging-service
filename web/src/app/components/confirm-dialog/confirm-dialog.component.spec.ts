import { TestBed } from '@angular/core/testing';
import { DialogRef } from '../../services/dialog-lifecycle';
import { ConfirmDialogComponent } from './confirm-dialog.component';

describe('ConfirmDialog result contract', () => {
  function setup() {
    const close = vi.fn();
    TestBed.configureTestingModule({
      providers: [{ provide: DialogRef, useValue: { close } }],
    });
    TestBed.overrideComponent(ConfirmDialogComponent, {
      set: { template: '', imports: [] },
    });
    const { componentInstance } = TestBed.createComponent(ConfirmDialogComponent);
    return { dialog: componentInstance, close };
  }

  it('returns only the confirm action on confirmation', () => {
    const { dialog, close } = setup();
    dialog.confirm();
    expect(close).toHaveBeenCalledWith({ action: 'confirm' });
  });

  it('returns the secondary action on an explicit secondary choice', () => {
    const { dialog, close } = setup();
    dialog.secondary();
    expect(close).toHaveBeenCalledWith({ action: 'secondary' });
  });

  it('dismisses without choosing either action on back', () => {
    const { dialog, close } = setup();
    dialog.requestBack();
    expect(close).toHaveBeenCalledWith();
  });
});
