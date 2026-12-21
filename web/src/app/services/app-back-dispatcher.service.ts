import { DestroyRef, Injectable, inject } from '@angular/core';
import { HomeLifetime } from './home-lifetime.service';
import { NavigationDepth } from './navigation-depth.service';
import { PLATFORM, type PlatformBridge } from './platform-bridge';

export type AppBackHandler = () => boolean;

/** Fixed layered entry point shared by UI and platform back. */
@Injectable({ providedIn: 'root' })
export class AppBackDispatcherService {
  private pageDialogs?: { handle: AppBackHandler };
  private readonly handlers: Array<{ handle: AppBackHandler }> = [];
  private workspace?: { handle: AppBackHandler };
  private fallback?: AppBackHandler;

  private busy = false;

  constructor() {
    const home = inject(HomeLifetime);
    const depth = inject(NavigationDepth);
    const platform = inject(PLATFORM);
    const commit = () => this.commit(home, platform);
    depth.install(commit);
    window.__SOMS_BACK__ = commit;
    inject(DestroyRef).onDestroy(() => {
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

  /** Native and browser back share this synchronous entry. A re-entrant call is dropped. */
  private commit(home: HomeLifetime, platform: PlatformBridge): void {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.handleBack() || !home.isReady()) return;
      platform.rootBack();
    } finally {
      this.busy = false;
    }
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
