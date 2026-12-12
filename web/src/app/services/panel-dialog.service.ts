import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import type { DlgInfo } from './dialog-contracts';
import { DialogController, type DialogEntry } from './dialog-controller';

/** External owner lookup only; workspace instance ownership determines back dispatch. */
@Injectable({ providedIn: 'root' })
export class PanelDialogRegistry {
  private readonly owners = new Set<PanelDialogController>();
  readonly revision = signal(0);
  register(owner: PanelDialogController): () => void {
    this.owners.add(owner);
    this.revision.update(value => value + 1);
    return () => {
      if (this.owners.delete(owner)) this.revision.update(value => value + 1);
    };
  }
  find(threadId: number): PanelDialogController | undefined {
    return [...this.owners].find(owner => owner.threadId === threadId);
  }
}

@Injectable()
export class PanelDialogController extends DialogController<DlgInfo & DialogEntry> {
  readonly dialogs = this.entries.asReadonly();
  threadId?: number;

  constructor() {
    super();
    inject(DestroyRef).onDestroy(inject(PanelDialogRegistry).register(this));
  }

  open(info: Omit<DlgInfo, 'id'>, result?: (result: unknown) => void): number {
    return this.openEntry({ ...info, onResult: result });
  }
}
