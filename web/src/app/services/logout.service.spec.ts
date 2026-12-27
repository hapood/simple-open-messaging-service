import { TestBed } from '@angular/core/testing';
import { from, of, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { LogoutService } from './logout.service';
import { WebsocketService } from './websocket.service';
import { PopupType } from './dialog-contracts';
import { DialogService } from './dialog.service';
import { GlobalDialogController } from './dialog-controller';
import { provideDialogComponents } from './dialog-component-registry';
import { LogoutDecisionDialogComponent } from '../components/logout-dialog/logout-decision-dialog.component';
import { LogoutRetryDialogComponent } from '../components/logout-dialog/logout-retry-dialog.component';
import { AppDataLifetime } from './app-data-lifetime.service';
import type { LogoutOperation } from './session/logout-operation';

describe('Home logout interaction', () => {
  function setup() {
    const logout = vi.fn();
    const disconnect = vi.fn();
    TestBed.configureTestingModule({ providers: [
      provideDialogComponents(), GlobalDialogController, DialogService, LogoutService,
      { provide: AuthService, useValue: { logout } },
      { provide: WebsocketService, useValue: { disconnect } },
    ] });
    const page = TestBed.inject(GlobalDialogController);
    const dialogs = TestBed.inject(DialogService);
    const service = TestBed.inject(LogoutService);
    dialogs.openProfile();
    page.entries()[0].ref.close();
    TestBed.inject(AppDataLifetime).end();
    // Page ownership, not the popup type, determines whether a window can open.
    const window = dialogs.popupDlg(PopupType.NEW_GROUP);
    expect(window.signal.aborted).toBe(false);
    window.close();
    return { service, page, logout, disconnect };
  }

  it.each(['retry', 'localOnly'] as const)('accepts explicit %s after the session ends', async choice => {
    const { service, page, logout, disconnect } = setup();
    const decision = vi.fn();
    logout.mockImplementation((decide: LogoutOperation['decide']) =>
      from(decide({ status: 'timedOut' }).then(decision)));
    service.logout();
    service.logout();
    expect(logout).toHaveBeenCalledOnce();
    const [dialog] = page.entries();
    expect(dialog.component).toBe(LogoutDecisionDialogComponent);
    expect(dialog.ref.signal.aborted).toBe(false);
    expect(disconnect).not.toHaveBeenCalled();
    dialog.ref.close(choice);
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    expect(decision).toHaveBeenCalledWith(choice);
  });

  it('does not equate dismissal with consent and waits for retry', async () => {
    const { service, page, logout, disconnect } = setup();
    logout.mockImplementationOnce((decide: LogoutOperation['decide']) =>
      from(decide({ status: 'transportFailure' }))).mockReturnValueOnce(of(undefined));
    service.logout();
    page.entries()[0].ref.close();
    await vi.waitFor(() => expect(page.entries()[0]?.component).toBe(LogoutRetryDialogComponent));
    expect(logout).toHaveBeenCalledOnce();
    page.entries()[0].ref.close('retry');
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
  });

  it('offers only explicit retry after a cleanup failure', async () => {
    const { service, page, logout, disconnect } = setup();
    logout.mockReturnValueOnce(throwError(() => new Error('storage unavailable'))).mockReturnValueOnce(of(undefined));
    service.logout();
    await vi.waitFor(() => expect(page.entries()[0]?.component).toBe(LogoutRetryDialogComponent));
    expect(disconnect).not.toHaveBeenCalled();
    page.entries()[0].ref.close('retry');
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    expect(logout).toHaveBeenCalledTimes(2);
  });
});
