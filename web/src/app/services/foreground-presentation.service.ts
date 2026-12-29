import { Injectable, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { PLATFORM } from './platform-bridge';

/** Shared UI observation. Unknown host focus never admits a visible read. */
@Injectable({ providedIn: 'root' })
export class ForegroundPresentation {
  readonly focused = toSignal(inject(PLATFORM).foreground$, { initialValue: false });
}
