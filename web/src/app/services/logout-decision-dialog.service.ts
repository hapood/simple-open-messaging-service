import { Injectable, Injector, inject } from '@angular/core';
import { AppIconType } from '../components/icon/model';
import { LogoutDecisionService } from './logout-decision.service';
import type {
  LogoutDecision,
  UnconfirmedLogout,
} from './session/logout-operation';

/** Two explicit actions; dismissal never authorizes credential deletion. */
@Injectable({ providedIn: 'root' })
export class LogoutDecisionDialogService extends LogoutDecisionService {
  private readonly injector = inject(Injector);

  async decide(outcome: UnconfirmedLogout): Promise<LogoutDecision> {
    const { DialogService } = await import('./dialog.service');
    const { PopupType } = await import('./dialog-contracts');
    return new Promise((resolve, reject) => {
      this.injector.get(DialogService).popupDlg(
        PopupType.CONFIRM,
        {
          requireChoice: true,
          icon: AppIconType.ERROR_OUTLINE,
          titleKey: 'auth.logoutDecision.title',
          messageKey:
            outcome.status === 'timedOut'
              ? 'auth.logoutDecision.timeout'
              : 'auth.logoutDecision.failed',
          confirmKey: 'auth.logoutDecision.retry',
          cancelKey: 'auth.logoutDecision.localOnly',
        },
        (result) => {
          if (result?.action === 'confirm') resolve('retry');
          else if (result?.action === 'secondary') resolve('localOnly');
          else
            reject(
              new Error('Logout decision interrupted; credentials retained'),
            );
        },
      );
    });
  }
}
