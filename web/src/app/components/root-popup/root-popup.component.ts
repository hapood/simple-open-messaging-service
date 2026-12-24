import { ChangeDetectionStrategy, Component, ViewContainerRef, inject, viewChild } from '@angular/core';
import { GlobalDialogController } from '../../services/dialog-controller';
import { attachDialogHost } from '../dialog-shell/dialog-shell.component';

@Component({
  selector: 'app-root-popup',
  template: '<ng-container #outlet />',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      position: fixed;
      inset: 0;
      z-index: 1000;
      pointer-events: none;
      --dialog-safe-top: var(--soms-safe-top, 0px);
      --dialog-safe-bottom: var(--soms-safe-bottom, 0px);
    }
  `,
})
export class RootPopupComponent {
  private readonly owner = inject(GlobalDialogController);
  private readonly outlet = viewChild.required('outlet', { read: ViewContainerRef });

  ngAfterViewInit(): void {
    attachDialogHost(this.owner, this.outlet());
  }
}
