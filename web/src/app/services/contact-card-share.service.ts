import { inject, Injectable } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { EMPTY, Observable, catchError, defer, forkJoin, map, of, throwError } from 'rxjs';
import { isSessionSupersededError } from './session/session-identity';
import type { DialogRef } from './dialog-lifecycle';
import type { ForwardDialogResult } from '../components/forward-dialog/forward-dialog.component';
import type { ChatMsgData } from '../components/message-cards/chat-item';
import { uuid } from '../lib/uuid';
import { PopupType } from './dialog-contracts';
import { DialogService } from './dialog.service';
import { MsgService } from './message.service';
import { ConversationItem, messageCreatorKey, type ContactCardSendTarget } from './model';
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
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);
  private readonly profileNamespaces = inject(ProfileNamespaceRepository);

  /** Preparation belongs to the caller's work lifetime. A successful emission is
   * the admitted window ref, not a separate opened notification. */
  open(
    chat: ConversationItem,
    dialogs: DialogService,
  ): Observable<DialogRef | null> {
    return defer(() => {
      const self = this.sessionState.account();
      if (!self) return EMPTY;
      const target = {
        account: chat.account,
        namespaceId: chat.publisherNamespaceId,
        profileRev: chat.profileRev,
      };
      const displayName = chat.profile.name;
      const senderName = this.users.sessionProfile()?.name || self.account;
      const isGroup = chat.type === 'GROUP';
      const bio = chat.profile.bio ?? '';
      // The card is built from already-materialized thread display fields; the
      // routable address and root key come from the namespace binding. The
      // server still freezes the authoritative content from the pinned target.
      return this.profileNamespaces
        .resolve({
          publisherNamespaceId: 0,
          profileNamespaceId: target.namespaceId,
        })
        .pipe(
          map((binding) => {
            const domain = namespaceDisplayDomain(binding);
            if (!domain || !binding.rootPublicKey) {
              this.toast.warn(this.transloco.translate('forward.sendFailed'));
              return null;
            }
            const content = JSON.stringify({
              account: target.account,
              domain,
              publicKey: binding.rootPublicKey,
              displayName,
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
              name: senderName,
              text: content,
              time: '',
              contentType: 'CONTACT_CARD',
              images: null,
              file: null,
              createdAtMs: Date.now(),
            };
            return dialogs.popupDlg(
              PopupType.FORWARD,
              {
                kind: 'CHAT_CARD',
                recordKind: isGroup ? 'group' : 'chat',
                messages: [
                  {
                    id: -1,
                    name: displayName,
                    summary: this.transloco.translate(
                      isGroup ? 'contactCard.group' : 'contactCard.person',
                    ),
                    original: preview,
                  },
                ],
              },
              (result) => {
                if (result) this.send(result, target);
              },
            );
          }),
        );
    });
  }

  private send(
    result: ForwardDialogResult,
    target: ContactCardSendTarget,
  ): void {
    if (!result.threadIds.length) return;
    // Confirmation admits independent business sends, not work owned by the
    // now-closed picker. Each public send method binds its own request lifetime.
    forkJoin(result.threadIds.map(threadId =>
      this.messages.sendContactCard({ threadId, target, clientMessageId: uuid() }).pipe(
        map(response => response.code === 0),
        catchError(error => isSessionSupersededError(error)
          ? throwError(() => error)
          : of(false)),
      ),
    )).subscribe({
      next: outcomes => {
        const sent = outcomes.filter(Boolean).length;
        if (sent === outcomes.length) {
          this.toast.info(this.transloco.translate('forward.sent', { count: sent }));
        } else {
          this.toast.warn(this.transloco.translate(
            sent ? 'forward.partiallySent' : 'forward.sendFailed',
            { sent, total: outcomes.length },
          ));
        }
      },
      // Cancellation is a terminal notification from the request owner, not a
      // failed recipient and not an invitation to capture replacement app work.
      error: error => {
        if (!isSessionSupersededError(error)) {
          this.toast.warn(this.transloco.translate('forward.sendFailed'));
        }
      },
    });
  }
}
