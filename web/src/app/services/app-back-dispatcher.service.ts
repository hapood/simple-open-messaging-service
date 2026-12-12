import { Injectable, inject } from '@angular/core';
import { GlobalDialogController } from './dialog-controller';

export type AppBackHandler = () => boolean;

/** Fixed layered entry point shared by UI and platform back. */
@Injectable({ providedIn: 'root' })
export class AppBackDispatcherService {
  private readonly dialogs = inject(GlobalDialogController);
  private readonly handlers: Array<{ handle: AppBackHandler }> = [];
  private workspace?: { handle: AppBackHandler };
  private fallback?: AppBackHandler;

  constructor() {
    window.__SOMS_BACK__ = () => { this.handleBack(); };
  }

  setFallback(handler: AppBackHandler): void { this.fallback = handler; }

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
    if (this.dialogs.handleBack()) return true;
    if (this.workspace?.handle()) return true;
    for (const registration of [...this.handlers].reverse()) {
      if (this.handlers.includes(registration) && registration.handle()) return true;
    }
    return this.fallback?.() ?? false;
  }
}
