import { computed, Directive, inject, input, output } from '@angular/core';
import type {
  EntryChange,
  MessageEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { messageAuthorAvatarProfile } from '../../services/avatar-profile-ref';
import { UserAvatarType } from '../user-avatar/model';
import { MessageEntryDirective } from './message-entry.directive';

/** Shared bindings for single-message cards. The Chatbox owns the DOM anchor. */
@Directive()
export abstract class CardRow {
  readonly entry = input.required<MessageEntry>();
  readonly selectionMode = input(false);
  readonly entryChange = output<EntryChange>();
  readonly selected = computed(() =>
    this.entry().selections().has(this.entry().message.seq),
  );
  readonly profile = computed(() =>
    messageAuthorAvatarProfile(this.entry().message),
  );
  readonly avatarType = computed(() =>
    this.entry().view.isSelf ? UserAvatarType.SELF : UserAvatarType.OTHER,
  );
  readonly side = computed(() => (this.entry().view.isSelf ? 'self' : 'other'));
  private readonly tombs = inject(MessageEntryDirective);
  private deletedBinding?: AbortSignal;

  constructor() {
    this.tombs.tomb.subscribe((batch) => {
      const entry = this.entry();
      if (!batch.has(entry.message.seq) || this.inactive()) return;
      // Chatbox may defer removal. Block new actions synchronously.
      this.deletedBinding = this.tombs.bindingSignal();
      this.entryChange.emit({ kind: 'remove', renderId: entry.renderId });
    });
  }

  private inactive(): boolean {
    const binding = this.tombs.bindingSignal();
    return binding.aborted || this.deletedBinding === binding;
  }

  protected canOpen(): boolean {
    return !this.selectionMode() && !this.inactive();
  }
}
