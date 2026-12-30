import { TestBed } from '@angular/core/testing';
import { from, Observable, of, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { LogoutService } from './logout.service';
import { WebsocketService } from './websocket.service';
import { PopupType } from './dialog-contracts';
import { DialogService } from './dialog.service';
import { GlobalDialogController } from './dialog-controller';
import { provideDialogComponents } from './dialog-component-registry';
import { LogoutDialogComponent } from '../components/logout-dialog/logout-dialog.component';
import { AppDataLifetime } from './app-data-lifetime.service';
import type { LogoutOperation } from './session/logout-operation';

describe('Home logout interaction', () => {
  function setup() {
    const logout = vi.fn();
    const abortPendingLogoutRevocation = vi.fn();
    const disconnect = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideDialogComponents(),
        GlobalDialogController,
        DialogService,
        LogoutService,
        { provide: AuthService, useValue: { logout, abortPendingLogoutRevocation } },
        { provide: WebsocketService, useValue: { disconnect } },
      ],
    });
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
    return { service, page, logout, abortPendingLogoutRevocation, disconnect };
  }

  it('transitions a single modal from confirm to revoking without closing until completion', async () => {
    const { service, page, logout, disconnect } = setup();
    let completeRevoke!: () => void;
    logout.mockImplementation(
      () =>
        new Observable<void>((subscriber) => {
          completeRevoke = () => {
            subscriber.next();
            subscriber.complete();
          };
        }),
    );
    const onConfirmed = vi.fn();
    service.promptLogout(onConfirmed);
    expect(service.phase()).toBe('confirm');
    expect(service.pending()).toBe(false);
    expect(page.entries()).toHaveLength(1);
    const [dialog] = page.entries();
    expect(dialog.component).toBe(LogoutDialogComponent);

    service.confirmLogout();
    expect(onConfirmed).toHaveBeenCalledOnce();
    expect(service.phase()).toBe('revoking');
    expect(service.pending()).toBe(true);
    expect(page.entries()[0]?.ref).toBe(dialog.ref);
    expect(disconnect).not.toHaveBeenCalled();

    completeRevoke();
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    expect(page.entries()).toHaveLength(0);
  });

  it('dismisses cleanly during confirm without starting logout', () => {
    const { service, page, logout } = setup();
    const onConfirmed = vi.fn();
    service.promptLogout(onConfirmed);
    expect(page.entries()).toHaveLength(1);

    service.cancelConfirm();
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
    expect(service.pending()).toBe(false);
    expect(page.entries()).toHaveLength(0);
  });

  it('aborts in-flight revocation immediately when forced local logout is chosen mid-wait', async () => {
    const { service, logout, abortPendingLogoutRevocation, disconnect } = setup();
    const decision = vi.fn();
    let triggerOutcome!: () => void;
    logout.mockImplementation((decide: LogoutOperation['decide']) =>
      from(
        new Promise<void>((resolve) => {
          triggerOutcome = resolve;
        }).then(() => decide({ status: 'timedOut' }).then(decision)),
      ),
    );
    abortPendingLogoutRevocation.mockImplementation(() => triggerOutcome());

    service.logout();
    expect(service.phase()).toBe('revoking');

    service.chooseLocalOnly();
    expect(abortPendingLogoutRevocation).toHaveBeenCalledOnce();

    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    expect(decision).toHaveBeenCalledWith('localOnly');
  });

  it.each(['retry', 'localOnly'] as const)(
    'accepts explicit %s after the session ends',
    async (choice) => {
      const { service, page, logout, disconnect } = setup();
      const decision = vi.fn();
      logout.mockImplementation((decide: LogoutOperation['decide']) =>
        from(decide({ status: 'timedOut' }).then(decision)),
      );
      service.logout();
      service.logout();
      expect(logout).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(service.phase()).toBe('decision'));
      const [dialog] = page.entries();
      expect(dialog.component).toBe(LogoutDialogComponent);
      expect(dialog.ref.signal.aborted).toBe(false);
      expect(disconnect).not.toHaveBeenCalled();
      if (choice === 'retry') service.chooseRetry();
      else service.chooseLocalOnly();
      await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
      expect(decision).toHaveBeenCalledWith(choice);
    },
  );

  it('does not equate unexpected modal release with consent and waits for retry', async () => {
    const { service, page, logout, disconnect } = setup();
    logout
      .mockImplementationOnce((decide: LogoutOperation['decide']) =>
        from(decide({ status: 'transportFailure' })),
      )
      .mockReturnValueOnce(of(undefined));
    service.logout();
    await vi.waitFor(() => expect(service.phase()).toBe('decision'));
    page.entries()[0].ref.close();
    await vi.waitFor(() => expect(service.phase()).toBe('interrupted'));
    expect(page.entries()[0]?.component).toBe(LogoutDialogComponent);
    expect(logout).toHaveBeenCalledOnce();
    service.chooseRetry();
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
  });

  it('offers only explicit retry after a cleanup failure', async () => {
    const { service, page, logout, disconnect } = setup();
    logout
      .mockReturnValueOnce(throwError(() => new Error('storage unavailable')))
      .mockReturnValueOnce(of(undefined));
    service.logout();
    await vi.waitFor(() => expect(service.phase()).toBe('interrupted'));
    expect(page.entries()[0]?.component).toBe(LogoutDialogComponent);
    expect(disconnect).not.toHaveBeenCalled();
    service.chooseRetry();
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    expect(logout).toHaveBeenCalledTimes(2);
  });
});
