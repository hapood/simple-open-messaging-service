import { DOCUMENT, DestroyRef, Injectable, inject } from '@angular/core';

/** Only the active menu owns document listeners. A stale release cannot close its successor. */
@Injectable({ providedIn: 'root' })
export class ExclusiveMenuService {
  private readonly document = inject(DOCUMENT);
  private active?: () => void;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.active?.());
  }

  register(close: () => void): () => void {
    this.active?.();
    const dismiss = () => {
      if (this.active !== dismiss) return;
      this.active = undefined;
      this.document.removeEventListener('click', dismiss);
      this.document.removeEventListener('keydown', escape);
      this.document.removeEventListener('scroll', dismiss, true);
      close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
    };
    this.active = dismiss;
    this.document.addEventListener('click', dismiss);
    this.document.addEventListener('keydown', escape);
    this.document.addEventListener('scroll', dismiss, true);
    return dismiss;
  }
}
