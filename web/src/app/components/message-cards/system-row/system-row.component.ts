import {
  parseSystemMessageContent,
  type SystemEventAddress,
} from '../../../../../../shared/system-message-content';
import { MessageEntryDirective } from '../message-entry.directive';
import type { EntryChange, MessageEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { ClientStorage } from '../../../services/client-storage';
import { ConversationListService } from '../../../services/conversation-list.service';

import {
  unevidencedProfileDemand,
  type ProfileDemand,
} from '../../../../../../shared/profile-demand';
import { SessionStateService } from '../../../services/session-state.service';
import {
  Component,
  computed,
  inject,
  input,
  output,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { LanguageService } from '../../../services/language.service';
import type { SystemMessageItem } from '../chat-item';
import { UserNameComponent } from '../../user-name/user-name.component';
import type { ResolvedProfile } from '../../../services/profile-store.service';

@Component({
  selector: 'app-msg-system-row',
  host: { '[attr.data-render-id]': 'entry().renderId' },
  standalone: true,
  hostDirectives: [{
    directive: MessageEntryDirective,
    inputs: ['tombs', 'bindingSignal'],
  }],
  imports: [UserNameComponent],
  template: `
    <div class="system-message-wrap">
      <div class="system-message" role="status">
        <span class="system-names">@for (part of labelSegments(); track $index) {@if ($index > 0) {@for (member of names(); track member.key) {@if (!$first) {、}<app-user-name
          [request]="member.request"
          [alias]="member.alias"
          (resolved)="rememberParticipantProfile(member.identity, $event)"
        />}}{{ part }}}</span>
        @if (!isDeletion() && data().time) {
          <time class="system-suffix">{{ data().time }}</time>
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      box-sizing: border-box;
      padding: 0 var(--chat-timeline-inset-inline);
    }
    // TODO: Coordinate separator-adjacent spacing in the Entry renderer without
    // restoring a message-owned date row or omitting this standalone row's gap.
    .system-message-wrap {
      padding-top: var(--chat-timeline-gap-item);
    }
    .system-message {
      display: block;
      width: fit-content;
      max-width: min(32rem, 90%);
      min-height: 24px;
      margin: 0 auto;
      padding: 2px 10px;
      box-sizing: border-box;
      border-radius: 999px;
      color: var(--chat-system-text);
      background: var(--chat-system-bg);
      border: 1px solid var(--chat-system-border);
      font-size: 12px;
      line-height: 18px;
      text-align: center;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .system-names,
    .system-suffix {
      display: inline;
    }
    time {
      margin-left: 2px;
      opacity: 0.7;
    }
  `,
})
export class SystemRowComponent {
  readonly entry = input.required<MessageEntry>();
  readonly selectionMode = input(false);
  readonly selected = computed(() => this.entry().selections.has(this.data().msgId));
  readonly entryChange = output<EntryChange>();
  private readonly tombSubscription = inject(MessageEntryDirective);
  private deleted = false;
  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService);

  readonly data = input.required<SystemMessageItem>();
  readonly isShowHead = input(false);
  readonly isGroupStart = input(false);
  private readonly webdb = inject(ClientStorage);
  private readonly conversations = inject(ConversationListService);
  private readonly sessionState = inject(SessionStateService);
  readonly isDeletion = computed(() => {
    const data = this.data();
    return data.type === 'system' && data.deletionType !== undefined;
  });
  private readonly event = computed(() =>
    this.isDeletion() ? null : parseSystemMessageContent(this.data().text),
  );
  private readonly displayIdentity = computed(
    (): SystemEventAddress | undefined => {
      const event = this.event();
      if (!event) return undefined;
      if ('participants' in event) {
        const self = this.sessionState.account();
        return event.participants.find(
          (participant) =>
            participant.account !== self?.account ||
            participant.publisherNamespaceId !== self?.namespaceId ||
            participant.profileNamespaceId !== 0,
        );
      }
      if ('members' in event) return event.members[0];
      if ('member' in event) return event.member;
      if (event.type === 'GROUP_CREATED') return event.creator;
      if (event.type === 'GROUP_OWNER_TRANSFERRED') return event.newOwner;
      return undefined;
    },
  );
  private readonly displayIdentities = computed(
    (): readonly SystemEventAddress[] => {
      const event = this.event();
      if (!event) return [];
      if ('members' in event) return event.members;
      const single = this.displayIdentity();
      return single ? [single] : [];
    },
  );

  constructor() {

    this.tombSubscription.tomb.subscribe((seqs) => {
      const entry = this.entry();
      if (this.deleted || !seqs.has(this.data().msgId)) return;
      this.deleted = true;
      this.entryChange.emit({ kind: 'remove', renderId: entry.renderId });
    });
    // TODO: Preview-target updates must replace previewData, not remove this message.
    // Angular owns child reuse and destruction; do not stop name/avatar consumers here.
  }

  private readonly nameMarker = '\uFFF0system-name\uFFF1';
  readonly labelSegments = computed(() => this.label().split(this.nameMarker));

  readonly names = computed(() => {
    const data = this.data();
    const event = this.event();
    return this.displayIdentities().map((identity) => {
      const key = this.identityKey(identity);
      const revision = data.localSystemProfileRevs?.[key] ?? identity.profileRev;
      const demand = this.profileDemand(data, identity, revision);
      const alias = identity.publisherNamespaceId === 0
        ? this.conversations.items().find((item) => item.type === 'P2P' &&
            item.account === identity.account &&
            item.publisherNamespaceId === identity.profileNamespaceId)?.alias ?? ''
        : '';
      return {
        key, identity, alias,
        request: revision > 0 && revision === identity.profileRev && event &&
          (event.type === 'FRIEND_ADDED' || (data.isGroupConversation && [
            'GROUP_CREATED', 'GROUP_JOINED', 'GROUP_ADMIN_GRANTED',
            'GROUP_ADMIN_REVOKED', 'GROUP_OWNER_TRANSFERRED',
          ].includes(event.type)))
          ? demand : unevidencedProfileDemand(demand),
      };
    });
  });

  rememberParticipantProfile(identity: SystemEventAddress, profile: ResolvedProfile): void {
    const data = this.data();
    if (!data.threadId || profile.rev === identity.profileRev) return;
    void this.webdb.correctSystemMessageProfile(
      data.threadId, data.msgId, identity.account,
      identity.publisherNamespaceId, identity.profileNamespaceId, profile.rev,
    );
  }

  private identityKey(identity: SystemEventAddress): string {
    return JSON.stringify([
      identity.publisherNamespaceId,
      identity.profileNamespaceId,
      identity.account,
    ]);
  }

  private profileDemand(
    data: SystemMessageItem,
    identity: SystemEventAddress,
    revision: number,
  ): ProfileDemand {
    const item = data.threadId
      ? this.conversations
          .items()
          .find((candidate) => candidate.threadId === data.threadId)
      : undefined;
    if (data.isGroupConversation && item?.type === 'GROUP') {
      return {
        publisherNamespaceId: identity.publisherNamespaceId,
        lookup: 'GROUP_MEMBER_PROFILE',
        target: {
          profileNamespaceId: identity.profileNamespaceId,
          account: identity.account,
          rev: revision,
        },
        groupAccount: item.account,
      };
    }
    return {
      publisherNamespaceId: identity.publisherNamespaceId,
      lookup: 'ACCOUNT_PROFILE',
      target: {
        profileNamespaceId: identity.profileNamespaceId,
        account: identity.account,
        rev: revision,
      },
    };
  }

  private isCurrentUser(identity: SystemEventAddress): boolean {
    const self = this.sessionState.account();
    return (
      !!self &&
      identity.account === self.account &&
      identity.publisherNamespaceId === self.namespaceId &&
      identity.profileNamespaceId === 0
    );
  }

  readonly label = computed(() => {
    this.language.lang();
    try {
      const data = this.data();
      const deletionType =
        data.type === 'system' ? data.deletionType : undefined;
      if (deletionType === 'USER_RETRACTION')
        return this.transloco.translate('chat.messageRetracted');
      if (deletionType === 'MODERATION_REMOVAL')
        return this.transloco.translate('chat.messageRemovedByAdmin');
      const body = this.event();
      if (!body) return this.fallback('invalid system message content');
      if (body.type === 'CALL_ENDED') {
        const call = body;
        const media = this.transloco.translate(
          call.mediaType === 'VIDEO' ? 'call.videoCall' : 'call.audioCall',
        );
        const direction = this.transloco.translate(
          this.isCurrentUser(call.caller)
            ? 'call.record.outgoing'
            : 'call.record.incoming',
        );
        const result = this.transloco.translate(
          call.outcome === 'completed'
            ? 'call.ended'
            : `call.record.${call.outcome}`,
        );
        const duration =
          call.connectedAt === undefined
            ? ''
            : ` · ${Math.floor((call.endedAt - call.connectedAt) / 60000)}:${String(Math.floor((call.endedAt - call.connectedAt) / 1000) % 60).padStart(2, '0')}`;
        const waitMs = (call.connectedAt ?? call.endedAt) - call.initiatedAt;
        const waiting = this.transloco.translate('call.record.waiting', {
          duration: `${Math.floor(waitMs / 60000)}:${String(Math.floor(waitMs / 1000) % 60).padStart(2, '0')}`,
        });
        const started = new Date(call.initiatedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
        return `${direction} · ${media} · ${result} · ${started} · ${waiting}${duration}`;
      }
      const name = this.displayIdentity() ? this.nameMarker : '';
      const translate = (key: string) =>
        this.transloco.translate(`chat.systemMessage.${key}`, { name });
      switch (body.type) {
        case 'FRIEND_ADDED':
          return translate('friendAdded');
        case 'FRIEND_REMOVED':
          if (
            body.initiator.account === '$system' &&
            body.initiator.profileNamespaceId === 0
          )
            return translate('friendRemoved');
          if (this.isCurrentUser(body.initiator))
            return name
              ? translate('friendRemovedSelf')
              : translate('friendRemoved');
          return translate('friendRemovedOther');
        case 'GROUP_CREATED':
          return translate('groupCreated');
        case 'GROUP_JOINED': {
          const names = this.nameMarker;
          return this.formatBatchAction(
            names,
            body.totalCount,
            body.members.length,
            'groupJoined',
          );
        }
        case 'GROUP_LEFT': {
          if (
            body.totalCount === 1 &&
            body.members.some((m) => this.isCurrentUser(m))
          ) {
            return translate('groupLeftSelf');
          }
          const names = this.nameMarker;
          return this.formatBatchAction(
            names,
            body.totalCount,
            body.members.length,
            'groupLeft',
          );
        }
        case 'GROUP_DISSOLVED':
          return translate('groupDissolved');
        case 'GROUP_ADMIN_GRANTED':
          return translate('groupAdminGranted');
        case 'GROUP_ADMIN_REVOKED':
          return translate('groupAdminRevoked');
        case 'GROUP_OWNER_TRANSFERRED':
          return translate('groupOwnerTransferred');
      }
      return this.fallback('unknown system message type');
    } catch (error) {
      return this.fallback('failed to render system message', error);
    }
  });

  private formatBatchAction(
    names: string,
    totalCount: number,
    shownCount: number,
    key: 'groupJoined' | 'groupLeft',
  ): string {
    const base = this.transloco.translate(`chat.systemMessage.${key}`, {
      name: names,
    });
    if (totalCount <= shownCount) return base;
    const extra = this.transloco.translate(
      'chat.systemMessage.groupMembersExtra',
      {
        totalCount,
        extraCount: totalCount - shownCount,
      },
    );
    return names
      ? `${names}${extra} ${base.replace(names, '').trim()}`
      : `${extra.trim()} ${base.trim()}`;
  }

  private fallback(reason: string, error?: unknown): string {
    console.error(`[system-message] ${reason}`, error ?? this.data().text);
    try {
      return this.transloco.translate('chat.systemMessage.updated');
    } catch (translationError) {
      console.error(
        '[system-message] failed to translate fallback',
        translationError,
      );
      return 'Conversation updated';
    }
  }
}
