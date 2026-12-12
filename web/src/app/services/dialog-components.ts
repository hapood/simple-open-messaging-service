import { InjectionToken, type Type } from '@angular/core';
import type { PopupType } from './dialog-contracts';
import type { DialogLifecycle } from './dialog-lifecycle';

/** Implemented by the application composition root; the opener never imports dialog components. */
export interface DialogComponents {
  popups: Record<PopupType, () => Type<DialogLifecycle>>;
  settings: Type<DialogLifecycle>;
  settingsDialog: Type<DialogLifecycle>;
}
export const DIALOG_COMPONENTS = new InjectionToken<DialogComponents>(
  'DIALOG_COMPONENTS',
);
