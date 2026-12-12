import { inject, Injectable } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import type { ForwardDialogResult } from '../components/forward-dialog/forward-dialog.component';
import type { ChatMsgData } from '../components/message-cards/chat-item';
import { uuid } from '../lib/uuid';
import { PopupType } from './dialog-contracts';
import { DialogService } from './dialog.service';
import { MsgService } from './message.service';
import { ConversationItem, messageCreatorKey } from './model';
import { namespaceDisplayDomain } from './profile-namespace-domain';
import { ProfileNamespaceRepository } from './profile-namespace-store.service';
import { SessionStateService } from './session-state.service';
import { ToastService } from './toast.service';
import { UserService } from './user.service';

/** Opens the contact-card picker and sends the selected conversation identity to its recipients. */
@Injectable({ providedIn: 'root' })
export class ContactCardShareService {
  private readonly messages = inject(MsgService);
  private readonly users = inject(UserService);
  private readonly sessionState = inject(SessionStateService);
  private readonly route = inject(DialogService);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);
  private readonly profileNamespaces = inject(ProfileNamespaceRepository);

  open(chat: ConversationItem): void {
    const self = this.sessionState.account();
    if (!self) return;
    void this.openResolved(chat, self);
  }

  private async openResolved(
    chat: ConversationItem,
    self: ReturnType<SessionStateService['account']>,
  ): Promise<void> {
    if (!self) return;
    const isGroup = chat.type === 'GROUP';
    const bio = chat.profile.bio ?? '';
    // The card is built from already-materialized thread display fields; the
    // routable address and root key come from the namespace binding. The
    // server still freezes the authoritative content from the pinned target.
    const binding = await firstValueFrom(
      this.profileNamespaces.resolve({
        publisherNamespaceId: 0,
        profileNamespaceId: chat.publisherNamespaceId,
      }),
    );
    const domain = namespaceDisplayDomain(binding);
    if (!domain || !binding.rootPublicKey) {
      this.toast.warn(this.transloco.translate('forward.sendFailed'));
      return;
    }
    const content = JSON.stringify({
      account: chat.account,
      domain,
      publicKey: binding.rootPublicKey,
      displayName: chat.profile.name,
      bio: bio ?? '',
    });
    const preview: ChatMsgData = {
      type: 'msg',
      msgId: -1,
      creator: messageCreatorKey({
        account: self.account,
        namespaceId: self.namespaceId,
      }),
      isSelf: true,
      name: this.users.sessionProfile()?.name || self.account,
      text: content,
      time: '',
      contentType: 'CONTACT_CARD',
      images: null,
      file: null,
      createdAtMs: Date.now(),
    };
    this.route.popupDlg(
      PopupType.FORWARD,
      {
        kind: 'CHAT_CARD',
        recordKind: isGroup ? 'group' : 'chat',
        messages: [
          {
            id: -1,
            name: chat.profile.name,
            summary: this.transloco.translate(
              isGroup ? 'contactCard.group' : 'contactCard.person',
            ),
            original: preview,
          },
        ],
      },
      (result) => {
        if (result) void this.send(result, chat);
      },
    );
  }

  private async send(
    result: ForwardDialogResult,
    chat: ConversationItem,
  ): Promise<void> {
    const outcomes = await Promise.all(
      result.threadIds.map(async (threadId) => {
        try {
          const response = await firstValueFrom(
            this.messages.sendContactCard({
              threadId,
              target: {
                account: chat.account,
                namespaceId: chat.publisherNamespaceId,
                profileRev: chat.profileRev,
              },
              clientMessageId: uuid(),
            }),
          );
          return response.code === 0;
        } catch {
          return false;
        }
      }),
    );
    const sent = outcomes.filter(Boolean).length;
    this.toast[sent === outcomes.length ? 'info' : 'warn'](
      sent > 0
        ? this.transloco.translate('forward.sendSuccess')
        : this.transloco.translate('forward.sendFailed'),
    );
  }
}
