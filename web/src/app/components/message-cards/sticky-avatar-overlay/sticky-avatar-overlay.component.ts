import {
  Component,
  computed,
  input,
  ChangeDetectionStrategy,
} from '@angular/core';
import type { StickyAvatarView } from '../../../lib/sticky-avatar';
import { AvatarComponent } from '../../user-avatar/avatar.component';

/** Positioning belongs to the geometry helper; this layer paints the row's live presentation. */
@Component({
  selector: 'app-sticky-avatar-overlay',
  imports: [AvatarComponent],
  template: `
    <div
      class="sa-avatar sa-avatar--other"
      [class.sa-avatar--visible]="avatar()?.side === 'other'"
      [style.top.px]="other()?.top ?? 0"
    >
      @if (other(); as current) {
        <app-avatar [view]="current.presentation()" />
      }
    </div>
    <div
      class="sa-avatar sa-avatar--self"
      [class.sa-avatar--visible]="avatar()?.side === 'self'"
      [style.top.px]="self()?.top ?? 0"
    >
      @if (self(); as current) {
        <app-avatar [view]="current.presentation()" />
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './sticky-avatar-overlay.component.scss',
})
export class StickyAvatarOverlayComponent {
  readonly avatar = input<StickyAvatarView | null>(null);
  readonly prepared = input<StickyAvatarView | null>(null);
  // Derive from the input synchronously: handoff detectChanges must not depend
  // on a second effect publishing the identity after visibility was committed.
  readonly other = computed(() => {
    const value = this.avatar() ?? this.prepared();
    return value?.side === 'other' ? value : null;
  });
  readonly self = computed(() => {
    const value = this.avatar() ?? this.prepared();
    return value?.side === 'self' ? value : null;
  });
}
