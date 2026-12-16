import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Injector, inject } from '@angular/core';
import { DialogHostDirective } from '../../services/dialog-host.directive';
import { GlobalDialogController } from '../../services/dialog-controller';

/** Mounts the global ref stack. Dialogs own layout, backdrop, motion and keyboard/focus behavior. */
@Component({
  selector: 'app-root-popup',
  imports: [DialogHostDirective, NgComponentOutlet],
  templateUrl: './root-popup.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './root-popup.component.scss',
})
export class RootPopupComponent {
  protected readonly parentInjector = inject(Injector);
  protected readonly rootDialogs = inject(GlobalDialogController).entries.asReadonly();
}
