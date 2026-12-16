import { DestroyRef, Injectable, inject } from '@angular/core';

export type AppBackHandler = () => boolean;

/** Fixed layered entry point shared by UI and platform back. */
@Injectable({ providedIn: 'root' })
export class AppBackDispatcherService {
  private pageDialogs?: { handle: AppBackHandler };
  private readonly handlers: Array<{ handle: AppBackHandler }> = [];
  private workspace?: { handle: AppBackHandler };
  private fallback?: AppBackHandler;

  constructor() {
    // Native commits request a history traversal, never direct UI dismissal.
    // TODO: Connect the serial history scheduler here: queue while synchronizing,
    // then invoke history.back(). Browser navigation events dispatch UI Back.
    // A ready root without a traversal target uses Rust root policy; missing
    // readiness or a timeout never grants permission to background.
    const ingress = () => {
      console.error('TODO: connect native Back ingress to the history scheduler');
    };
    window.__SOMS_BACK__ = ingress;
    inject(DestroyRef).onDestroy(() => {
      if (window.__SOMS_BACK__ === ingress) delete window.__SOMS_BACK__;
      this.handlers.length = 0;
      this.workspace = undefined;
      this.pageDialogs = undefined;
      this.fallback = undefined;
    });
  }

  setFallback(handler: AppBackHandler): void { this.fallback = handler; }

  registerPageDialogs(handle: AppBackHandler): () => void {
    const registration = { handle };
    this.pageDialogs = registration;
    return () => {
      if (this.pageDialogs === registration) this.pageDialogs = undefined;
    };
  }

  registerWorkspace(handle: AppBackHandler): () => void {
    const registration = { handle };
    this.workspace = registration;
    return () => {
      if (this.workspace === registration) this.workspace = undefined;
    };
  }

  register(handle: AppBackHandler): () => void {
    const registration = { handle };
    this.handlers.push(registration);
    return () => {
      const index = this.handlers.indexOf(registration);
      if (index !== -1) this.handlers.splice(index, 1);
    };
  }

  handleBack(): boolean {
    if (this.pageDialogs?.handle()) return true;
    if (this.workspace?.handle()) return true;
    for (const registration of [...this.handlers].reverse()) {
      if (this.handlers.includes(registration) && registration.handle()) return true;
    }
    return this.fallback?.() ?? false;
  }
}
