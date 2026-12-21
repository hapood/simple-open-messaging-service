import { inject, Injectable } from '@angular/core';
import { appVersion } from '../version';
import { flushConsoleBuffer } from './log-buffer';
import { PLATFORM } from './platform-bridge';
import type { DiagnosticsManifest } from './platform/diagnostics';
import { ClientCompatService } from './client-compat.service';

/** Shared native diagnostic-bundle uploader used by Settings and the live log panel. */
@Injectable({ providedIn: 'root' })
export class DiagnosticsReportService {
  private readonly platform = inject(PLATFORM);
  private readonly clientCompat = inject(ClientCompatService);

  async upload(): Promise<number> {
    const diagnostics = this.platform.diagnostics;
    const manifest = this.buildManifest();
    // Persist every pending JS console line before Rust reads the durable files into the bundle.
    await flushConsoleBuffer();
    return diagnostics.upload(manifest);
  }

  buildManifest(at = Date.now()): DiagnosticsManifest {
    const update = this.clientCompat.status();
    return {
      app: appVersion,
      server: update?.serverVersion ?? '',
      platform: this.platform.kind === 'browser' ? 'web' : this.platform.kind,
      origin: this.platform.origin.apiOrigin(),
      at,
    };
  }
}
