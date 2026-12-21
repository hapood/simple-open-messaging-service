import { Injectable } from '@angular/core';

const STUB = 'soms-history-stub';
const LAYER = 'soms-history-depth';

/** Anonymous business depth. The prevention stub is not included. */
@Injectable({ providedIn: 'root' })
export class NavigationDepth {
  private business = 0;
  private selfPops = 0;
  private installed = false;
  private onUserBack: (() => void) | null = null;

  install(onUserBack: () => void): void {
    if (this.installed || typeof history === 'undefined') return;
    this.installed = true;
    this.onUserBack = onUserBack;
    history.pushState({ somsHistory: STUB }, '');
    window.addEventListener('popstate', event => this.onPop(event));
  }

  /** Integer delta only. Zero is ignored. A negative total is an error. */
  adjust(delta: number): void {
    if (!Number.isInteger(delta) || delta === 0) return;
    const next = this.business + delta;
    if (next < 0) throw new Error('navigation depth became negative');
    if (typeof history === 'undefined') {
      this.business = next;
      return;
    }
    if (delta > 0) {
      for (let i = 0; i < delta; i++) history.pushState({ somsHistory: LAYER }, '');
    } else {
      this.selfPops += -delta;
      history.go(delta);
    }
    this.business = next;
  }

  private onPop(event: PopStateEvent): void {
    if (this.selfPops > 0) {
      this.selfPops -= 1;
      return;
    }
    const state = event.state && typeof event.state === 'object'
      ? event.state
      : { somsHistory: STUB };
    history.pushState(state, '');
    this.onUserBack?.();
  }
}
