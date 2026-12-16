import { Injectable, inject } from '@angular/core';
import { ServerConfigDialogComponent } from '../pages/server-config-page/server-config-dialog.component';
import { GlobalDialogController } from './dialog-controller';
import type { DialogRef } from './dialog-lifecycle';
import { ServerConfigurationWorkService } from './server-configuration-work.service';

/** Page-owned opener. The popup stack is the only window state authority. */
@Injectable()
export class ServerConfigDialogService {
  private readonly dialogs = inject(GlobalDialogController);
  private readonly work = inject(ServerConfigurationWorkService);

  open(): DialogRef {
    const existing = this.dialogs.entries().find(
      entry => entry.component === ServerConfigDialogComponent,
    );
    if (existing) return existing.ref;

    // Authentication invalidation is synchronous. Capture the new dialog's work
    // only after it has retired the old pre-login work.
    const releaseEditing = this.work.begin();
    try {
      const ref = this.dialogs.openEntry({ component: ServerConfigDialogComponent });
      ref.closed$.subscribe(reason => {
        // Owner teardown/clear releases resources without restarting a departing
        // QR view. No business result callback is needed for this cleanup.
        releaseEditing(reason === 'close');
      });
      return ref;
    } catch (error) {
      releaseEditing(false);
      throw error;
    }
  }
}
