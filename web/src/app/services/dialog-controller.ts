import { DestroyRef, Injectable, inject, signal, untracked } from '@angular/core';
import { DialogRef, type DialogReleaseReason } from './dialog-lifecycle';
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
  readonly occludesUnderlay?: boolean;
  setCovered?(covered: boolean, animated: boolean, durationMs?: number): void;
  holdUnderlay?(): void;
}

export interface DialogBasePlane {
  readonly rank: number;
  readonly active: boolean;
  readonly occludesUnderlay: boolean;
  setCovered(covered: boolean, animated: boolean, durationMs?: number): void;
  holdUnderlay?(): void;
}

type Mount = (entry: DialogWindow) => void;

/** One ordered registry per page or Chatbox. Entries are an observation API,
 * never rendering instructions. Exiting layers still own input and Back. */
export class DialogController {
  private readonly basePlanes = new Set<DialogBasePlane>();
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
      this.basePlanes.clear();
    });
  }

  protected captureDialogSignal(): AbortSignal {
    return this.cancellation.signal;
  }

  /** Register a persistent base plane (e.g. rank 0 Home thread list, rank 1 Workspace)
   * beneath dynamic dialog shells so full-screen compact slides coordinate underlay parallax uniformly. */
  registerBasePlane(plane: DialogBasePlane): () => void {
    this.basePlanes.add(plane);
    this.syncCoverage(false);
    return () => {
      if (this.basePlanes.delete(plane)) {
        plane.setCovered(false, false);
        this.syncCoverage(false);
      }
    };
  }

  /** Re-evaluate coverage across base planes and mounted dialog shells. */
  notifyPlaneMotion(animated: boolean, durationMs?: number): void {
    this.syncCoverage(animated, durationMs);
  }

  /** Freeze in-flight underlay animations beneath a plane preparing a replacement frame. */
  holdPlaneUnderlays(abovePlane?: DialogBasePlane | DialogLayer): void {
    const planes = this.orderedPlanes();
    const limit = abovePlane ? planes.indexOf(abovePlane) : planes.length;
    for (let i = 0; i < (limit >= 0 ? limit : planes.length); i++) {
      planes[i].holdUnderlay?.();
    }
  }

  private orderedPlanes(): Array<DialogBasePlane | DialogLayer> {
    const bases = [...this.basePlanes]
      .filter(plane => plane.active)
      .sort((a, b) => a.rank - b.rank);
    return [...bases, ...this.layers];
  }

  private planeOccludes(plane: DialogBasePlane | DialogLayer): boolean {
    return 'current' in plane
      ? Boolean(plane.occludesUnderlay && !plane.current.ref.closed)
      : plane.occludesUnderlay;
  }

  private syncCoverage(animated: boolean, durationMs?: number): void {
    const planes = this.orderedPlanes();
    let coveredAbove = false;
    for (let i = planes.length - 1; i >= 0; i--) {
      const plane = planes[i];
      plane.setCovered?.(coveredAbove, animated, durationMs);
      if (this.planeOccludes(plane)) {
        coveredAbove = true;
      }
    }
    for (const base of this.basePlanes) {
      if (!base.active) base.setCovered(false, false);
    }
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
      if (this.layers.delete(layer)) {
        this.publish();
        this.syncCoverage(false);
      }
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
    this.syncCoverage(false);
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
    this.syncCoverage(false);
  }

  handleBack(): boolean {
    const top = this.entries().at(-1);
    if (!top) return false;
    top.ref.requestBack();
    return true;
  }
}

@Injectable()
export class GlobalDialogController extends DialogController {}
