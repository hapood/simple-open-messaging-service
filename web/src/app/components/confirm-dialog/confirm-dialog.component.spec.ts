import { TestBed } from '@angular/core/testing';
import { ConfirmDialogComponent } from './confirm-dialog.component';
import { RouteService } from '../../services/route.service';

describe('ConfirmDialog result contract', () => {
  function setup() {
    const closeDlg = vi.fn();
    TestBed.configureTestingModule({
      providers: [{ provide: RouteService, useValue: { closeDlg } }],
    });
    TestBed.overrideComponent(ConfirmDialogComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(ConfirmDialogComponent);
    fixture.componentRef.setInput('messageKey', 'common.confirm');
    return { fixture, closeDlg };
  }

  it('returns an object with unchecked state without a checkbox', () => {
    const { fixture, closeDlg } = setup();
    fixture.componentInstance.confirm();
    expect(closeDlg).toHaveBeenCalledWith({ action: 'confirm', checked: false });
  });

  it.each([false, true])('returns the checkbox state %s on confirmation', (checked) => {
    const { fixture, closeDlg } = setup();
    fixture.componentRef.setInput('checkboxKey', 'downloadTasks.deleteFiles');
    fixture.componentInstance.checked.set(checked);
    fixture.componentInstance.confirm();
    expect(closeDlg).toHaveBeenCalledWith({ action: 'confirm', checked });
  });

  it('distinguishes the secondary choice from dismissal', () => {
    const { fixture, closeDlg } = setup();
    fixture.componentInstance.cancel();
    expect(closeDlg).toHaveBeenCalledWith({ action: 'secondary' });
  });
});
