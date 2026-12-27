import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';

@Component({
  selector: 'app-dialog-action-footer',
  standalone: true,
  imports: [MatButtonModule],
  templateUrl: './dialog-action-footer.component.html',
  styleUrl: './dialog-action-footer.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DialogActionFooterComponent {
  readonly cancelLabel = input<string>();
  readonly secondaryLabel = input<string>();
  readonly secondaryColor = input<'primary' | 'warn'>();
  readonly secondaryDisabled = input(false);
  readonly primaryLabel = input<string>();
  readonly primaryColor = input<'primary' | 'warn'>('primary');
  readonly primaryDisabled = input(false);
  readonly cancelled = output<void>();
  readonly secondaryTriggered = output<void>();
  readonly confirmed = output<void>();
}
