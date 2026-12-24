import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { MessageEntry, AlbumEntry } from '../../lib/chat-box/chatbox-entry.contract';
import { messageAuthorAvatarProfile } from '../../services/avatar-profile-ref';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType } from '../user-avatar/model';

@Component({
  selector: 'app-message-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DemandAvatarComponent],
  template: `
    @if (avatar(); as author) {
      <div class="msg-avatar-rail" [class.msg-self]="first().view.isSelf">
        <div class="msg-avatar">
          <app-demand-avatar [profile]="author.profile" [account]="author.account" [type]="author.type" />
        </div>
      </div>
    }
    <div class="msg-group-entries" [class.left]="reserve() && !first().view.isSelf" [class.right]="reserve() && first().view.isSelf">
      <ng-content />
    </div>
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(0, 1fr); }
    .msg-avatar-rail, .msg-group-entries { grid-area: 1 / 1; }
    .left { padding-left: 48px; }
    .right { padding-right: 48px; }
    .msg-avatar-rail {
      justify-self: left;
      margin-inline: var(--chat-timeline-inset-inline);
      padding-top: var(--chat-timeline-gap-group);
      z-index: 1;
    }
    .msg-avatar-rail.msg-self { justify-self: right; }
    .msg-avatar { position: sticky; top: var(--chat-date-sticky-top, 0px); width: 40px; height: 40px; }
  `,
})
export class MessageGroupComponent {
  readonly first = input.required<MessageEntry | AlbumEntry>();
  readonly last = input.required<MessageEntry | AlbumEntry>();
  readonly reserve = computed(() => {
    const first = this.first();
    return first.view.hasAvatarColumn && !(first.kind === 'message' && first.message.contentType === 'SYSTEM');
  });
  readonly avatar = computed(() => {
    const first = this.first();
    if (!this.reserve() || !(first.view.isShowHead || this.last().view.isShowHead)) return null;
    const message = first.kind === 'message' ? first.message : first.messages[0];
    return { profile: messageAuthorAvatarProfile(message), account: message.creator.account,
      type: first.view.isSelf ? UserAvatarType.SELF : UserAvatarType.OTHER };
  });
}
