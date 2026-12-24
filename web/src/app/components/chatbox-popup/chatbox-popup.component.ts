import { ChangeDetectionStrategy, Component, ViewContainerRef, inject, viewChild } from '@angular/core';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { attachDialogHost } from '../dialog-shell/dialog-shell.component';

@Component({
  selector: 'app-chatbox-popup',
  template: '<ng-container #outlet />',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      position: absolute;
      inset: 0;
      z-index: 5;
      pointer-events: none;
      --dialog-safe-top: var(--soms-safe-top, 0px);
      --dialog-safe-bottom: var(--soms-safe-bottom, 0px);
    }
  `,
})
export class ChatboxPopupComponent {
  private readonly owner = inject(PanelDialogController);
  private readonly outlet = viewChild.required('outlet', { read: ViewContainerRef });

  ngAfterViewInit(): void {
    attachDialogHost(this.owner, this.outlet());
  }
}
