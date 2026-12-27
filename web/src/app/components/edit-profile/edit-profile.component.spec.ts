import { TestBed } from '@angular/core/testing';
import { PopupType, type ConfirmDialogResult } from '../../services/dialog-contracts';
import { DialogRef } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import { LogoutService } from '../../services/logout.service';
import { AppIconType } from '../icon/model';
import { EditProfileComponent } from './edit-profile.component';

describe('EditProfileComponent logout confirmation', () => {
  function setup() {
    const controller = new AbortController();
    const close = vi.fn();
    const dialogRef = new DialogRef(close, controller.signal);
    const popupDlg = vi.fn();
    const logout = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        { provide: DialogRef, useValue: dialogRef },
        { provide: DialogService, useValue: { popupDlg } },
        { provide: LogoutService, useValue: { logout } },
      ],
    });
    TestBed.overrideComponent(EditProfileComponent, {
      set: { template: '', imports: [] },
    });

    const component = TestBed.createComponent(EditProfileComponent).componentInstance;
    return { component, controller, close, popupDlg, logout };
  }

  it('asks for confirmation before closing the profile pane and starting logout', () => {
    const { component, close, popupDlg, logout } = setup();
    component.onLogout();

    expect(popupDlg).toHaveBeenCalledExactlyOnceWith(
      PopupType.CONFIRM,
      {
        icon: AppIconType.LOG_OUT,
        titleKey: 'auth.logoutConfirm.title',
        messageKey: 'auth.logoutConfirm.message',
        messageParams: {},
        confirmKey: 'nav.logout',
        secondaryKey: 'common.cancel',
        danger: true,
      },
      expect.any(Function),
    );
    expect(close).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();

    const onResult = popupDlg.mock.calls[0][2] as (
      result: ConfirmDialogResult | undefined,
    ) => void;
    onResult({ action: 'confirm' });

    expect(close).toHaveBeenCalledOnce();
    expect(logout).toHaveBeenCalledOnce();
  });

  it('keeps the profile pane open and skips logout on cancel or dismissal', () => {
    const { component, close, popupDlg, logout } = setup();
    component.onLogout();
    const onResult = popupDlg.mock.calls[0][2] as (
      result: ConfirmDialogResult | undefined,
    ) => void;

    onResult({ action: 'secondary' });
    onResult(undefined);

    expect(close).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });
});
