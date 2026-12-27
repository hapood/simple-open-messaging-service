import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppIconType, IconComponent } from '../icon/icon.component';

/**
 * Shared header bar for centered content modals (52px integer height, left-aligned
 * title, optional trailing close button). Secondary pages and full-panel adaptive
 * workspaces continue to use PageHeaderComponent.
 */
@Component({
  selector: 'app-modal-header',
  standalone: true,
  imports: [IconComponent, TranslocoPipe],
  templateUrl: './modal-header.component.html',
  styleUrl: './modal-header.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ModalHeaderComponent {
  readonly title = input.required<string>();
  readonly showClose = input(true);
  readonly closeDisabled = input(false);
  readonly closed = output<void>();

  readonly AppIconType = AppIconType;
}
