import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';

/** Admission barrier for authentication while server settings are being edited.
 * This owns no window, page, DialogRef or browser-history contribution.
 * The page-owned configuration opener acquires it before capturing dialog work
 * and releases it from ref.closed$, including teardown without business results.
 * TODO: Separate editing admission from native commit ownership; destroying a
 * view must not imply that Rust has completed an already-admitted save. */
@Injectable({ providedIn: 'root' })
export class ServerConfigurationWorkService {
  private readonly activeState = signal(false);
  readonly active = this.activeState.asReadonly();
  private readonly started = new Subject<void>();
  private readonly ended = new Subject<{ readonly resumeAuthentication: boolean }>();
  readonly started$ = this.started.asObservable();
  readonly ended$ = this.ended.asObservable();

  private editors = 0;

  /** Acquire before capturing dialog work. Each opener releases only its own
   * admission, including when old and new page lifetimes briefly overlap. */
  begin(): (resumeAuthentication: boolean) => void {
    this.editors += 1;
    if (this.editors === 1) {
      this.activeState.set(true);
      this.started.next();
    }

    let released = false;
    return (resumeAuthentication: boolean): void => {
      if (released) return;
      released = true;
      this.editors -= 1;
      if (this.editors !== 0) return;
      this.activeState.set(false);
      // Only the final editor may request resumption. Do not retain a prior
      // window's request and replay it after a later page is destroyed.
      this.ended.next({ resumeAuthentication });
    };
  }
}
