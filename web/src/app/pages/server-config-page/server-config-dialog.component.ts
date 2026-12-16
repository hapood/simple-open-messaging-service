import { ChangeDetectionStrategy, Component, inject, viewChild } from '@angular/core';
import { MaterialDialogComponent } from '../../components/material-dialog/material-dialog.component';
import { DialogRef, type DialogLifecycle } from '../../services/dialog-lifecycle';
import { ServerConfigPageComponent } from './server-config-page.component';

/** Business presentation owned by the configuration dialog, not the stack host. */
@Component({
  selector: 'app-server-config-dialog',
  imports: [MaterialDialogComponent, ServerConfigPageComponent],
  template: `
    <app-material-dialog [isShow]="true">
      <div class="frame">
        <app-server-config-page [dialog]="true" (closed)="close()" />
      </div>
    </app-material-dialog>
  `,
  styles: [`
    .frame { position:absolute; inset:0; display:flex; align-items:center;
      justify-content:center; padding:calc(16px + var(--soms-safe-top, 0px)) 16px
      calc(16px + var(--soms-safe-bottom, 0px)); box-sizing:border-box; pointer-events:none; }
    app-server-config-page { pointer-events:auto; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServerConfigDialogComponent implements DialogLifecycle {
  private readonly ref = inject(DialogRef);
  private readonly form = viewChild(ServerConfigPageComponent);

  requestBack(): void { this.form()?.handleBack(); }
  close(): void { this.ref.close(); }
}
