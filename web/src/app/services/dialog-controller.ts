import { DestroyRef, Injectable, inject, signal, untracked } from '@angular/core';
import { DialogRef, type DialogReleaseReason } from './dialog-lifecycle';
import { SessionLifecycleService } from './session-lifecycle.service';
import type { DlgInfo } from './dialog-contracts';
import { presentationOf } from './dialog-presentation';

export interface DialogEntry extends DlgInfo {
  readonly onResult?: (result: unknown) => void;
}
export type DialogWindow = DialogEntry & { readonly ref: DialogRef };
export interface DialogLayer {
  readonly current: DialogWindow;
  stack(index: number, top: boolean): void;
  reopen(entry: DialogWindow): void;
  hide(): void;
  destroy(): void;
}

type Mount = (entry: DialogWindow) => void;

/** One ordered registry per page or Chatbox. Entries are an observation API,
 * never rendering instructions. Exiting layers still own input and Back. */
export class DialogController {
  private readonly layers = new Set<DialogLayer>();
  private readonly pending = new Set<DialogWindow>();
  private readonly snapshot = signal<readonly DialogWindow[]>([]);
  readonly entries = this.snapshot.asReadonly();
  private readonly cancellation = new AbortController();
  private mount?: Mount;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cancellation.abort();
      this.releaseAll('owner-destroyed');
    });
  }

  protected captureDialogSignal(): AbortSignal {
    return this.cancellation.signal;
  }

  attach(mount: Mount): () => void {
    if (this.mount) throw new Error('Dialog owner already has a host');
    this.mount = mount;
    for (const entry of this.pending) {
      this.pending.delete(entry);
      mount(entry);
    }
    return () => {
      this.mount = undefined;
      this.releaseAll('owner-destroyed');
    };
  }

  register(layer: DialogLayer): () => void {
    this.layers.add(layer);
    this.publish();
    return () => {
      if (this.layers.delete(layer)) this.publish();
    };
  }

  private publish(): void {
    const windows: DialogWindow[] = [];
    for (const layer of this.layers) {
      layer.stack(windows.length, windows.length === this.layers.size - 1);
      windows.push(layer.current);
    }
    this.snapshot.set([...windows, ...this.pending]);
  }

  openEntry(entry: DialogEntry): DialogRef {
    return untracked(() => this.open(entry));
  }

  private open(entry: DialogEntry): DialogRef {
    const parent = this.captureDialogSignal();
    parent.throwIfAborted();
    this.cancellation.signal.throwIfAborted();
    const existing = presentationOf(entry.component).singleton
      ? this.entries().find(item => item.component === entry.component)
      : undefined;
    if (existing && !existing.ref.closed) {
      this.bringToFront(existing.ref);
      return existing.ref;
    }
    const ref = new DialogRef(result => {
      const layer = this.find(ref);
      if (!layer && !this.pending.delete(window)) return;
      // End business work synchronously. A release listener may already have
      // reopened this same shell by the time release returns.
      if (!layer) this.publish();
      ref.release('close');
      if (layer?.current.ref === ref && this.layers.has(layer)) layer.hide();
      if (!this.cancellation.signal.aborted && !parent.aborted) entry.onResult?.(result);
    }, parent);
    const window = { ...entry, ref };
    const reuse = existing && this.find(existing.ref);
    if (reuse) {
      reuse.reopen(window);
      this.bringToFront(ref);
    } else if (this.mount) {
      this.mount(window);
    } else {
      // A page may request a dialog before Angular creates its outlet.
      this.pending.add(window);
      this.publish();
    }
    return ref;
  }

  private find(ref: DialogRef): DialogLayer | undefined {
    for (const layer of this.layers) if (layer.current.ref === ref) return layer;
    return undefined;
  }

  closeAllDialogs(): void {
    this.releaseAll('stack-cleared');
  }

  private releaseAll(reason: DialogReleaseReason): void {
    const windows = untracked(this.entries);
    const layers = [...this.layers];
    this.layers.clear();
    this.pending.clear();
    this.publish();
    for (const entry of windows) entry.ref.release(reason);
    for (const layer of layers) layer.destroy();
  }

  bringToFront(ref: DialogRef): void {
    if (ref.closed) return;
    const layer = this.find(ref);
    if (layer) {
      this.layers.delete(layer);
      this.layers.add(layer);
    } else {
      const pending = this.entries().find(entry => entry.ref === ref);
      if (!pending || !this.pending.delete(pending)) return;
      this.pending.add(pending);
    }
    this.publish();
  }

  handleBack(): boolean {
    const top = this.entries().at(-1);
    if (!top) return false;
    top.ref.requestBack();
    return true;
  }
}

@Injectable()
export class GlobalDialogController extends DialogController {
  private readonly sessions = inject(SessionLifecycleService);

  protected override captureDialogSignal(): AbortSignal {
    return this.sessions.capture().signal;
  }
}
