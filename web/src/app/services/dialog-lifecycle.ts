import { Injectable, InjectionToken, Injector } from '@angular/core';

export interface DialogLifecycle {
  requestBack(): void;
}

/** Exact owner-bound handle; stale handles never resolve another stack entry. */
export class DialogRef {
  private lifecycle?: DialogLifecycle;
  constructor(readonly id: number, readonly close: (result?: unknown) => void) {}

  register(lifecycle: DialogLifecycle): () => void {
    if (this.lifecycle) throw new Error('Dialog lifecycle already registered');
    this.lifecycle = lifecycle;
    return () => { if (this.lifecycle === lifecycle) this.lifecycle = undefined; };
  }

  requestBack(): void {
    // Before mounting and during exit there is no live view to dispatch to.
    this.lifecycle?.requestBack();
  }
}

export const DIALOG_REF = new InjectionToken<DialogRef>('DIALOG_REF');

@Injectable({ providedIn: 'root' })
export class DialogRegistry {
  private readonly refs = new Map<number, DialogRef>();
  private readonly injectors = new WeakMap<DialogRef, Injector>();

  bind(id: number, close: (result?: unknown) => void): DialogRef {
    let ref = this.refs.get(id);
    if (!ref) {
      ref = new DialogRef(id, close);
      this.refs.set(id, ref);
    }
    return ref;
  }

  requestBack(id: number): void { this.refs.get(id)?.requestBack(); }
  release(id: number): void { this.refs.delete(id); }

  injector(ref: DialogRef, parent: Injector): Injector {
    let injector = this.injectors.get(ref);
    if (!injector) {
      injector = Injector.create({ providers: [{ provide: DIALOG_REF, useValue: ref }], parent });
      this.injectors.set(ref, injector);
    }
    return injector;
  }
}
