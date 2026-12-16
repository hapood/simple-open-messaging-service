import { ChangeDetectionStrategy, Component, Injector, inject } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { DialogHostDirective } from '../../services/dialog-host.directive';
import { PanelDialogController } from '../../services/panel-dialog.service';

/** Mounts the owning Chatbox's stack; each dialog owns its presentation and events. */
@Component({
  selector: 'app-chatbox-popup',
  standalone: true,
  imports: [DialogHostDirective, NgComponentOutlet],
  templateUrl: './chatbox-popup.component.html',
  styleUrl: './chatbox-popup.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatboxPopupComponent {
  protected readonly parentInjector = inject(Injector);
  protected readonly dialogs = inject(PanelDialogController).dialogs;
}
