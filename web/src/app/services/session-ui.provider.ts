import type { Provider } from '@angular/core';
import { LogoutDecisionDialogService } from './logout-decision-dialog.service';
import { LogoutDecisionService } from './logout-decision.service';
import { ThreadNavigationIntentHandler } from './thread-navigation-intent-handler.service';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';

/** Composition-root bindings keep UI implementations out of session/domain imports.
 * Aliases preserve one owner per injector; implementations still resolve dialogs lazily. */
export function provideSessionUi(): Provider[] {
  return [
    { provide: LogoutDecisionService, useExisting: LogoutDecisionDialogService },
    {
      provide: ThreadNavigationIntentService,
      useExisting: ThreadNavigationIntentHandler,
    },
  ];
}
