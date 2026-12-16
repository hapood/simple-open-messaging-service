import {
  Component,
  computed,
  inject,
  input,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { LanguageService } from '../../../services/language.service';
import type { DateEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { formatDateSeparator } from '../date-format';

/** Independent content separator. Angular owns the view and its lifetime.
 * Vertical spacing uses padding so offsetHeight includes the full row. */
@Component({
  selector: 'app-msg-date-row',
  standalone: true,
  host: { '[attr.data-render-id]': 'entry().renderId' },
  template: `
    <div class="msg-date">
      <span>{{ label() }}</span>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './date-row.component.scss',
})
export class DateRowComponent {
  readonly entry = input.required<DateEntry>();
  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService);

  readonly label = computed(() => {
    this.language.lang();
    return formatDateSeparator(this.entry().timestamp, this.transloco);
  });
}
