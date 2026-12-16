import { Injectable } from '@angular/core';
import type { DlgInfo } from './dialog-contracts';
import { DialogController, type DialogEntry } from './dialog-controller';

/** Instance-local stack, provided by the owning Chatbox subtree. */
@Injectable()
export class PanelDialogController extends DialogController<DlgInfo & DialogEntry> {
  readonly dialogs = this.entries.asReadonly();
  private bindingSignal?: AbortSignal;

  /** Called by the owning host when it admits a new binding, after clearing old
   * windows. Existing refs retain the signal captured when they were opened. */
  bind(signal: AbortSignal): void {
    signal.throwIfAborted();
    if (this.entries().length > 0) {
      throw new Error('Clear old dialogs before binding a new dialog owner');
    }
    this.bindingSignal = signal;
  }

  protected override captureDialogSignal(): AbortSignal {
    const signal = this.bindingSignal;
    if (!signal) {
      // Snapshot/search hosts must supply their own admitted content lifetime too.
      throw new Error('Internal dialogs require a bound content lifetime');
    }
    signal.throwIfAborted();
    return signal;
  }
}
