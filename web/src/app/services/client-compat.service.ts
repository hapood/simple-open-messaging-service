import { Injectable, inject, signal } from '@angular/core';
import { PLATFORM } from './platform-bridge';
import type { ClientCompatStatus } from './platform/origin';

/** Read-only server information for the installed client. */
@Injectable({ providedIn: 'root' })
export class ClientCompatService {
  private readonly platform = inject(PLATFORM);
  readonly status = signal<ClientCompatStatus | null>(null);
  readonly probedOrigin = signal('');

  async check(): Promise<void> {
    const capability = this.platform.origin;
    if (this.platform.kind === 'browser' || capability.apiOriginIsEmpty())
      return;
    try {
      const origin = await capability.getActiveApiOrigin();
      this.status.set(await capability.checkClientCompat(origin));
      this.probedOrigin.set(origin);
    } catch (e) {
      console.warn('client compatibility probe failed', e);
    }
  }
}
