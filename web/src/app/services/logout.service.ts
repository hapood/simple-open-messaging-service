import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { PopupType } from './dialog-contracts';
import type { DialogRef } from './dialog-lifecycle';
import { DialogService } from './dialog.service';
import type { LogoutDecision, UnconfirmedLogout } from './session/logout-operation';
import { WebsocketService } from './websocket.service';

export type LogoutDialogPhase = 'confirm' | 'revoking' | 'decision' | 'interrupted';

/** Home owns the unified multi-stage logout modal from confirmation through terminal cleanup. */
@Injectable()
export class LogoutService {
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(DialogService);
  private readonly ws = inject(WebsocketService);

  readonly pending = signal(false);
  readonly phase = signal<LogoutDialogPhase>('confirm');
  readonly outcome = signal<UnconfirmedLogout | null>(null);

  private dialogRef: DialogRef | null = null;
  private onConfirmedCallback?: () => void;
  private pendingDecision: {
    resolve: (decision: LogoutDecision) => void;
    reject: (error: Error) => void;
  } | null = null;
  private pendingInterruptedRetry: (() => void) | null = null;
  private queuedLocalOnly = false;

  /** Open the unified confirmation modal. `onConfirmed` runs once the user commits to signing out
   *  (e.g. closing the underlying profile pane while keeping the logout modal mounted). */
  promptLogout(onConfirmed?: () => void): void {
    if (this.pending()) return;
    if (this.dialogRef && !this.dialogRef.closed) {
      this.onConfirmedCallback = onConfirmed;
      return;
    }
    this.phase.set('confirm');
    this.outcome.set(null);
    this.onConfirmedCallback = onConfirmed;
    this.openModal();
  }

  /** Direct entry into the revocation stage when confirmation was already obtained. */
  logout(): void {
    if (this.pending()) return;
    this.outcome.set(null);
    this.onConfirmedCallback = undefined;
    this.startRevocation();
  }

  cancelConfirm(): void {
    if (this.pending() || this.phase() !== 'confirm') return;
    this.onConfirmedCallback = undefined;
    const ref = this.dialogRef;
    this.dialogRef = null;
    ref?.close();
  }

  confirmLogout(): void {
    if (this.pending() || this.phase() !== 'confirm') return;
    const callback = this.onConfirmedCallback;
    this.onConfirmedCallback = undefined;
    callback?.();
    this.startRevocation();
  }

  chooseLocalOnly(): void {
    if (!this.pending()) return;
    if (this.pendingDecision) {
      const { resolve } = this.pendingDecision;
      this.pendingDecision = null;
      this.outcome.set(null);
      this.phase.set('revoking');
      resolve('localOnly');
      return;
    }
    if (this.phase() === 'revoking') {
      // User clicked force local logout while remote revocation is still in flight:
      // queue the decision and immediately abort the in-flight revocation request.
      this.queuedLocalOnly = true;
      this.auth.abortPendingLogoutRevocation();
    }
  }

  chooseRetry(): void {
    if (!this.pending()) return;
    if (this.pendingDecision) {
      const { resolve } = this.pendingDecision;
      this.pendingDecision = null;
      this.outcome.set(null);
      this.phase.set('revoking');
      resolve('retry');
      return;
    }
    if (this.pendingInterruptedRetry) {
      const retry = this.pendingInterruptedRetry;
      this.pendingInterruptedRetry = null;
      this.outcome.set(null);
      this.phase.set('revoking');
      retry();
    }
  }

  private startRevocation(): void {
    this.pending.set(true);
    this.queuedLocalOnly = false;
    this.phase.set('revoking');
    this.ensureModalOpen();
    void this.run().catch((error) =>
      console.error('[logout] dialog unavailable', error),
    );
  }

  private openModal(): void {
    const ref = this.dialogs.popupDlg(PopupType.LOGOUT, undefined, () => {
      if (this.dialogRef === ref) {
        this.dialogRef = null;
      }
      this.handleUnexpectedModalRelease();
    });
    this.dialogRef = ref;
  }

  private ensureModalOpen(): void {
    if (!this.dialogRef || this.dialogRef.closed) {
      this.openModal();
    }
  }

  private handleUnexpectedModalRelease(): void {
    if (!this.pending()) return;
    if (this.pendingDecision) {
      const { reject } = this.pendingDecision;
      this.pendingDecision = null;
      reject(new Error('Logout decision interrupted; credentials retained'));
    } else if (this.pendingInterruptedRetry) {
      this.ensureModalOpen();
    }
  }

  private async run(): Promise<void> {
    for (;;) {
      try {
        await firstValueFrom(this.auth.logout((outcome) => this.decide(outcome)));
        break;
      } catch (error) {
        console.error('[logout] operation interrupted', error);
        this.queuedLocalOnly = false;
        this.outcome.set(null);
        this.phase.set('interrupted');
        await new Promise<void>((resolve) => {
          this.pendingInterruptedRetry = resolve;
          this.ensureModalOpen();
        });
      }
    }
    const ref = this.dialogRef;
    this.dialogRef = null;
    ref?.close();
    // Auth owns document replacement. Never navigate the terminated Home to login.
    try {
      this.ws.disconnect();
    } catch {
      /* Transport already stopped. */
    }
  }

  private decide(outcome: UnconfirmedLogout): Promise<LogoutDecision> {
    if (this.queuedLocalOnly) {
      this.queuedLocalOnly = false;
      this.outcome.set(null);
      this.phase.set('revoking');
      return Promise.resolve('localOnly');
    }
    this.outcome.set(outcome);
    this.phase.set('decision');
    this.ensureModalOpen();
    return new Promise<LogoutDecision>((resolve, reject) => {
      this.pendingDecision = { resolve, reject };
    });
  }
}
