import type { Provider } from '@angular/core';
import { ThreadNavigationIntentHandler } from './thread-navigation-intent-handler.service';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';

/** Composition-root bindings keep UI implementations out of session/domain imports.
 * Aliases preserve one owner per injector; implementations still resolve dialogs lazily. */
export function provideSessionUi(): Provider[] {
  return [
    {
      provide: ThreadNavigationIntentService,
      useExisting: ThreadNavigationIntentHandler,
    },
  ];
}
