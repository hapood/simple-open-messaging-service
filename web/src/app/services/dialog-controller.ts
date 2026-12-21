import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { DialogRef, type DialogReleaseReason } from './dialog-lifecycle';
import { SessionLifecycleService } from './session-lifecycle.service';
import type { DlgInfo } from './dialog-contracts';

export interface DialogEntry {
  /** Business result only on a valid local close. Cleanup observes ref.closed$;
   * stack clearing and owner destruction never deliver a business result. */
  readonly onResult?: (result: unknown) => void;
}

/** Same owner/host protocol at every mount scope. A nonempty stack always consumes back.
 * TODO: Publish owned depth changes to the shared history scheduler. Global stacks
 * participate while mounted; local stacks participate only through their active,
 * visible Chatbox owner. Opening/closing hidden local windows must not push/pop
 * browser history. Close-all and owner destruction release participation once.
 * Browser-consumed Back and UI close must not both decrement the same placeholder.
 * History entries stay anonymous; actual refs remain the window authority. */
export class DialogController<T extends DialogEntry> {
  readonly entries = signal<readonly (T & { readonly ref: DialogRef })[]>([]);
  private readonly cancellation = new AbortController();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cancellation.abort();
      this.releaseAll('owner-destroyed');
    });
  }

  protected captureDialogSignal(): AbortSignal {
    return this.cancellation.signal;
  }

  openEntry(entry: T): DialogRef {
    const parentSignal = this.captureDialogSignal();
    parentSignal.throwIfAborted();
    if (this.cancellation.signal.aborted) throw new Error('Cannot open a dialog on a destroyed owner');
    // Establish window lifetime before publishing the mount request. Closing before
    // Angular creates the component must still invalidate its ref and signal.
    const ref = new DialogRef(result => this.closeRef(ref, result, parentSignal), parentSignal);
    this.entries.update(entries => [...entries, { ...entry, ref } as T & { readonly ref: DialogRef }]);
    return ref;
  }

  /** Close exactly this window, retaining all other stack entries. */
  private closeRef(ref: DialogRef, result: unknown, parentSignal: AbortSignal): void {
    if (this.cancellation.signal.aborted || ref.closed) return;
    const entries = this.entries();
    const entry = entries.find(entry => entry.ref === ref);
    if (!entry) return;
    this.entries.set(entries.filter(candidate => candidate !== entry));
    ref.release('close');
    if (!this.cancellation.signal.aborted && !parentSignal.aborted)
      entry.onResult?.(result);
  }

  /** Close this owner's stack without delivering business results. */
  closeAllDialogs(): void {
    this.releaseAll('stack-cleared');
  }

  private releaseAll(reason: DialogReleaseReason): void {
    const entries = this.entries();
    // Detach the entire snapshot before notifying consumers. Reentrant opens
    // belong to a new stack and must not be cleared by this release pass.
    this.entries.set([]);
    for (const entry of entries) entry.ref.release(reason);
  }

  bringToFront(ref: DialogRef): void {
    if (ref.closed || this.cancellation.signal.aborted) return;
    this.entries.update(entries => {
      const index = entries.findIndex(entry => entry.ref === ref);
      if (index < 0 || index === entries.length - 1) return entries;
      return [...entries.slice(0, index), ...entries.slice(index + 1), entries[index]];
    });
  }

  handleBack(): boolean {
    const top = this.entries().at(-1);
    if (!top) return false;
    top.ref.requestBack();
    return true;
  }
}

@Injectable()
export class GlobalDialogController extends DialogController<DlgInfo & DialogEntry> {
  private readonly sessions = inject(SessionLifecycleService);

  protected override captureDialogSignal(): AbortSignal {
    // Capture the page's current bootstrap/authenticated work at open time.
    // Page destruction independently closes every ref; parent work invalidation
    // suppresses business results without pretending the window was closed.
    // TODO: Submit remaining history contribution on teardown exactly once,
    // including page replacement; the router must not perform a second decrement.
    return this.sessions.capture().signal;
  }

}
