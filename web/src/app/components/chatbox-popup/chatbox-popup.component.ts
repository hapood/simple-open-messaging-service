import { Injector } from '@angular/core';
import { DialogHostDirective } from '../../services/dialog-host.directive';
import { DialogRegistry } from '../../services/dialog-lifecycle';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { A11yModule } from '@angular/cdk/a11y';
import { TranslocoPipe } from '@jsverse/transloco';
import { PanelDialogController } from '../../services/panel-dialog.service';

/** Renders conversation-scoped dialogs over the complete chatbox. The conversation host temporarily removes
 *  its composer while one is open, so the backdrop owns the entire interaction surface. */
@Component({
  selector: 'app-chatbox-popup',
  standalone: true,
  imports: [DialogHostDirective,A11yModule, NgComponentOutlet, TranslocoPipe],
  templateUrl: './chatbox-popup.component.html',
  styleUrl: './chatbox-popup.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatboxPopupComponent {
  protected readonly lifecycle = inject(DialogRegistry);
  private readonly parentInjector = inject(Injector);
  protected ref(id: number) { return this.controller.ref(id); }
  protected dialogInjector(id: number) { return this.lifecycle.injector(this.ref(id), this.parentInjector); }

  readonly threadId = input<number>();
  protected readonly controller = inject(PanelDialogController);
  protected readonly dialogs = this.controller.dialogs;

}
