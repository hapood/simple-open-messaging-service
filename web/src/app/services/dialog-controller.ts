import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { DialogRegistry } from './dialog-lifecycle';
import type { PaneEntry } from './nav-state.service';

export interface DialogEntry {
  readonly id: number;
  readonly onResult?: (result: unknown) => void;
}

let nextDialogId = 0;

/** Same owner/host protocol at every mount scope. A nonempty stack always consumes back. */
export class DialogController<T extends DialogEntry> {
  readonly lifecycle = inject(DialogRegistry);
  readonly entries = signal<readonly T[]>([]);
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.clear(false);
    });
  }

  openEntry(entry: Omit<T, 'id'>): number {
    const id = nextDialogId++;
    if (!this.destroyed) this.entries.update(entries => [...entries, { ...entry, id } as T]);
    return id;
  }

  close(id: number, result?: unknown): void {
    if (this.destroyed) return;
    const entries = this.entries();
    const index = entries.findIndex(entry => entry.id === id);
    if (index < 0) return;
    this.entries.set(entries.slice(0, index));
    for (const entry of entries.slice(index)) this.lifecycle.release(entry.id);
    for (let i = entries.length - 1; i >= index && !this.destroyed; i--)
      entries[i].onResult?.(i === index ? result : undefined);
  }

  clear(notify: boolean): void {
    const entries = this.entries();
    this.entries.set([]);
    for (const entry of entries) this.lifecycle.release(entry.id);
    if (notify) for (let i = entries.length - 1; i >= 0 && !this.destroyed; i--)
      entries[i].onResult?.(undefined);
  }

  ref(id: number) {
    return this.lifecycle.bind(id, result => this.close(id, result));
  }

  handleBack(): boolean {
    const top = this.entries().at(-1);
    if (!top) return false;
    this.lifecycle.requestBack(top.id);
    return true;
  }
}

@Injectable({ providedIn: 'root' })
export class GlobalDialogController extends DialogController<PaneEntry> {
  override handleBack(): boolean {
    const top = this.entries().at(-1);
    if (top?.kind === 'gallery') {
      this.close(top.id);
      return true;
    }
    return super.handleBack();
  }
}
