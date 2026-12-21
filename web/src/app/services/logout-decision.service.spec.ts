import { TestBed } from '@angular/core/testing';
import { PopupType } from './dialog-contracts';
import { DialogService } from './dialog.service';
import { LogoutDecisionService } from './logout-decision.service';
import { LogoutDecisionDialogService } from './logout-decision-dialog.service';
import { provideSessionUi } from './session-ui.provider';

describe('LogoutDecisionService', () => {
  let result: (
    value: import('./dialog-contracts').ConfirmDialogResult | undefined,
  ) => void;
  const popupDlg = vi.fn();

  beforeEach(() => {
    popupDlg.mockReset();
    popupDlg.mockImplementation((_type, _inputs, callback) => {
      result = callback;
      return { id: 1 };
    });
    TestBed.configureTestingModule({
      providers: [
        provideSessionUi(),
        { provide: DialogService, useValue: { popupDlg } },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it('aliases the existing contract to one lazily resolved dialog implementation', () => {
    expect(TestBed.inject(LogoutDecisionService)).toBe(
      TestBed.inject(LogoutDecisionDialogService),
    );
    expect(popupDlg).not.toHaveBeenCalled();
  });

  it('requires an explicit retry and explains an uncertain timeout', async () => {
    const pending = TestBed.inject(LogoutDecisionService).decide({
      status: 'timedOut',
    });
    await vi.waitFor(() => expect(popupDlg).toHaveBeenCalledOnce());
    expect(popupDlg).toHaveBeenCalledWith(
      PopupType.CONFIRM,
      expect.objectContaining({
        messageKey: 'auth.logoutDecision.timeout',
        confirmKey: 'auth.logoutDecision.retry',
        cancelKey: 'auth.logoutDecision.localOnly',
        requireChoice: true,
      }),
      expect.any(Function),
    );
    result({ action: 'confirm', checked: false });
    expect(await pending).toBe('retry');
  });

  it('returns local-only only for the explicit secondary action', async () => {
    const pending = TestBed.inject(LogoutDecisionService).decide({
      status: 'httpFailure',
      status_code: 503,
    });
    await vi.waitFor(() => expect(popupDlg).toHaveBeenCalledOnce());
    result({ action: 'secondary' });
    expect(await pending).toBe('localOnly');
  });

  it('does not interpret navigation dismissal as consent to delete credentials', async () => {
    const pending = TestBed.inject(LogoutDecisionService).decide({
      status: 'transportFailure',
    });
    const rejected = expect(pending).rejects.toThrow('credentials retained');
    await vi.waitFor(() => expect(popupDlg).toHaveBeenCalledOnce());
    result(undefined);
    await rejected;
  });
});
