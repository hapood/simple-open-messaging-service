import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { ConversationListService } from '../../services/conversation-list.service';
import { ForwardDialogComponent } from './forward-dialog.component';

import { ForwardRecentTargetsService } from '../../services/forward-recent-targets.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
import { LinkCardService } from '../../services/link-card.service';
import { messageCreatorKey } from '../../services/model';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { UserService } from '../../services/user.service';
import type { ChatMsgData } from '../message-cards/chat-item';
import { MESSAGE_THREAD_ADAPTER } from '../message-thread/message-thread-adapter';

describe('ForwardDialogComponent session identity', () => {
  it('previews forwarding with account identity before self display is hydrated', () => {
    const account = { userId: 1, account: 'me', namespaceId: 0 };
    const sessionProfile = signal<{ name: string } | undefined>(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: UserService, useValue: { sessionProfile } },
        {
          provide: SessionStateService,
          useValue: { account: signal(account) },
        },
        { provide: ConversationListService, useValue: { items: () => [] } },
        { provide: MESSAGE_THREAD_ADAPTER, useValue: {} },
        {
          provide: ForwardRecentTargetsService,
          useValue: { read: async () => [] },
        },
        {
          provide: SessionLifecycleService,
          useValue: { capture: () => ({}), isCurrent: () => true },
        },
        { provide: LinkCardService, useValue: {} },
        { provide: LinkCardGenerationService, useValue: {} },
        { provide: TranslocoService, useValue: {} },
      ],
    });
    const component = TestBed.runInInjectionContext(
      () => new ForwardDialogComponent(),
    );
    const original = {
      type: 'msg',
      text: 'hello',
      name: 'Peer',
      isSelf: false,
    } as ChatMsgData;
    Object.assign(component, { messages: signal([{ original }]) });

    expect(component['selfCreatorKey']()).toBe(messageCreatorKey(account));
    expect(component.directPreviewMessage()).toMatchObject({
      name: 'me',
      isSelf: true,
    });
    sessionProfile.set({ name: 'My display name' });
    expect(component.directPreviewMessage()).toMatchObject({
      name: 'My display name',
      isSelf: true,
    });
    sessionProfile.set(undefined);
    expect(component['selfCreatorKey']()).toBe(messageCreatorKey(account));
    expect(component.directPreviewMessage()).toMatchObject({
      name: 'me',
      isSelf: true,
    });
    component.ngOnDestroy();
  });
});
