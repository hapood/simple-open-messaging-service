import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { ForwardCard } from './forward-card';
@Component({
  selector: 'app-forward-content',
  imports: [TranslocoPipe],
  templateUrl: './forward-content.component.html',
  styleUrl: './forward-content.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ForwardCardContentComponent {
  readonly card = input.required<ForwardCard | null>();
  readonly time = input<string | null>();
}
