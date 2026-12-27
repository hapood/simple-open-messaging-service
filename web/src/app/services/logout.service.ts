import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { PopupType } from './dialog-contracts';
import { DialogService } from './dialog.service';
import type { LogoutDecision, UnconfirmedLogout } from './session/logout-operation';
import { WebsocketService } from './websocket.service';

/** Home owns interaction after the profile dialog closes and business work ends. */
@Injectable()
export class LogoutService {
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(DialogService);
  private readonly ws = inject(WebsocketService);
  readonly pending = signal(false);

  logout(): void {
    if (this.pending()) return;
    this.pending.set(true);
    void this.run().catch(error => console.error('[logout] dialog unavailable', error));
  }

  private async run(): Promise<void> {
    for (;;) {
      try {
        await firstValueFrom(this.auth.logout(outcome => this.decide(outcome)));
        break;
      } catch (error) {
        console.error('[logout] operation interrupted', error);
        await new Promise<void>(resolve => {
          this.dialogs.popupDlg(PopupType.LOGOUT_RETRY, undefined, result => {
            if (result === 'retry') resolve();
          });
        });
      }
    }
    // Auth owns document replacement. Never navigate the terminated Home to login.
    try { this.ws.disconnect(); } catch { /* Transport already stopped. */ }
  }

  private decide(outcome: UnconfirmedLogout): Promise<LogoutDecision> {
    return new Promise((resolve, reject) => {
      this.dialogs.popupDlg(PopupType.LOGOUT_DECISION, { outcome }, result => {
        if (result === 'retry' || result === 'localOnly') resolve(result);
        else reject(new Error('Logout decision interrupted; credentials retained'));
      });
    });
  }
}
