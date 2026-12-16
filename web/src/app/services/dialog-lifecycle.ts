import { Injector } from '@angular/core';
import { ReplaySubject } from 'rxjs';

export type DialogReleaseReason = 'close' | 'owner-destroyed' | 'stack-cleared';

/** The dialog owns Back interpretation. Delegate to a Back-capable active child
 * recursively before handling the dialog itself; stack owners never branch on
 * content kinds such as gallery. A dispatched Back must not escape to lower layers. */
export interface DialogLifecycle {
  requestBack(): void;
}

/** Exact owner-bound handle; stale handles never resolve another stack entry.
 * Each dialog's child injector provides this class with its own ref via useValue.
 * Never register a root singleton: DI identity does not determine DOM ownership. */
export class DialogRef {
  private lifecycle?: DialogLifecycle;
  private readonly injectors = new WeakMap<Injector, Injector>();

  injector(parent: Injector): Injector {
    let injector = this.injectors.get(parent);
    if (!injector) {
      injector = Injector.create({
        providers: [{ provide: DialogRef, useValue: this }],
        parent,
      });
      this.injectors.set(parent, injector);
    }
    return injector;
  }
  private readonly cancellation = new AbortController();
  private readonly releaseNotice = new ReplaySubject<DialogReleaseReason>(1);
  /** One local release notification, replayed to late consumers then completed.
   * Resource cleanup only, not a business result. Parent work abort does not emit.
   * The popup owner controls release; consumers never control it through this stream. */
  readonly closed$ = this.releaseNotice.asObservable();
  /** Work lifetime ends on binding invalidation or local closure. Parent abort
   * does not close the window; business code uses this signal to reject late work.
   * Closing this dialog never aborts its parent. */
  readonly signal: AbortSignal;

  constructor(
    private readonly closeOwned: (result?: unknown) => void,
    parentSignal: AbortSignal,
  ) {
    this.signal = AbortSignal.any([parentSignal, this.cancellation.signal]);
  }

  get closed(): boolean { return this.cancellation.signal.aborted; }

  readonly close = (result?: unknown): void => {
    if (!this.closed) this.closeOwned(result);
  };

  /** Owner termination invalidates retained handles before invoking callbacks. */
  release(reason: DialogReleaseReason): void {
    if (this.closed) return;
    this.lifecycle = undefined;
    this.cancellation.abort();
    this.releaseNotice.next(reason);
    this.releaseNotice.complete();
  }

  register(lifecycle: DialogLifecycle): () => void {
    if (this.closed) throw new Error('Cannot register a closed dialog');
    if (this.lifecycle) throw new Error('Dialog lifecycle already registered');
    this.lifecycle = lifecycle;
    return () => { if (this.lifecycle === lifecycle) this.lifecycle = undefined; };
  }

  requestBack(): void {
    // Before mounting and during exit there is no live view to dispatch to.
    if (!this.closed) this.lifecycle?.requestBack();
  }
}
