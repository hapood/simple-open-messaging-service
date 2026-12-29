import { Injectable } from '@angular/core';

/** One Back catch point for the mounted Home, independent of tabs and dialogs. */
@Injectable({ providedIn: 'root' })
export class HomeHistory {
  private mounted = false;
  private address = '/';

  /** True between Home mount and destruction. */
  active(): boolean {
    return this.mounted;
  }

  mount(back: () => void): () => void {
    this.mounted = true;
    this.address = location.pathname + location.search + location.hash;
    const push = () => history.pushState(history.state, '', this.address);
    push();
    const onPop = () => {
      if (location.pathname !== '/' && !/^\/chat\/[^/]+\/?$/.test(location.pathname)) return;
      push();
      back();
    };
    // Restore the active address before Router samples this same-document traversal.
    window.addEventListener('popstate', onPop, true);
    return () => {
      window.removeEventListener('popstate', onPop, true);
      this.mounted = false;
    };
  }

  replace(address: string): void {
    if (!this.mounted || this.address === address) return;
    history.replaceState(history.state, '', address);
    this.address = address;
  }
}
