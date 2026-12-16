import { DestroyRef, Directive, inject } from '@angular/core';
import { AppBackDispatcherService } from './app-back-dispatcher.service';
import { GlobalDialogController } from './dialog-controller';
import { DialogService } from './dialog.service';
import { ServerConfigDialogService } from './server-config-dialog.service';

/** Attach to each page root, not its popup child: descendants share one owner.
 * Angular page destruction releases the stack without business result callbacks.
 * TODO: Stack teardown submits its remaining -depth exactly once; the page
 * switcher must not separately close the stack or subtract the same contribution. */
@Directive({
  standalone: true,
  providers: [GlobalDialogController, DialogService, ServerConfigDialogService],
})
export class PageDialogScopeDirective {
  constructor() {
    const owner = inject(GlobalDialogController);
    inject(DestroyRef).onDestroy(
      inject(AppBackDispatcherService).registerPageDialogs(() => owner.handleBack()),
    );
  }
}
