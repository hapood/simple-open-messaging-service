import {
  Component,
  computed,
  input,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { UserAvatarType } from '../../user-avatar/model';
import { SnapshotAvatarComponent } from '../../user-avatar/snapshot-avatar.component';
import type { ContactCard } from '../card-content';
@Component({
  selector: 'app-contact-card-content',
  imports: [TranslocoPipe, SnapshotAvatarComponent],
  templateUrl: './contact-card-content.component.html',
  styleUrl: './contact-card-content.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContactCardContentComponent {
  readonly card = input.required<ContactCard | null>();
  readonly time = input<string | null>();
  readonly sender = input.required<string>();
  readonly isGroupCard = computed(
    () => this.card()?.account.startsWith('!') ?? false,
  );
  readonly cardAvatarType = computed(() =>
    this.isGroupCard() ? UserAvatarType.GROUP : UserAvatarType.OTHER,
  );
  readonly cardDomainSource = computed(() => {
    const card = this.card();
    return card
      ? ({ type: 'snapshot', domain: card.domain } as const)
      : undefined;
  });
}
