import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { GlobalDialogController } from './dialog-controller';
import { DialogRef } from './dialog-lifecycle';
import { Router } from '@angular/router';
import { ConversationService } from './conversation.service';
import { provideDialogComponents } from './dialog-component-registry';
import { DialogService } from './dialog.service';
import { LayoutService } from './layout.service';
import { NavStateMachineService } from './nav-state.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';
import type {
  NotificationReply,
  ThreadNavigationIntent,
} from './thread-navigation-intent';
import { provideSessionUi } from './session-ui.provider';
import { UserService } from './user.service';
import {
  parseLoginSessionId,
  type LoginSessionId,
} from './session/session-identity';

const login = parseLoginSessionId('11111111-1111-4111-8111-111111111111');

function reply(available = true): NotificationReply {
  return {
    isAvailable: vi.fn(() => available),
    consumed: vi.fn(() => undefined),
  };
}

describe('notification navigation with real navigation and route services', () => {
  let nav: NavStateMachineService;
  let route: DialogService;
  let service: ThreadNavigationIntentService;
  let lifecycle: SessionLifecycleService;

  beforeEach(() => {
    history.replaceState(null, '', '/');
    TestBed.configureTestingModule({
      providers: [
        provideDialogComponents(),
        provideSessionUi(),
        provideZonelessChangeDetection(),
        { provide: Router, useValue: {} },
        {
          provide: GlobalDialogController,
          useValue: {
            entries: vi.fn(() => []),
            openEntry: vi.fn(
              () => new DialogRef(vi.fn(), new AbortController().signal),
            ),
          },
        },
        { provide: LayoutService, useValue: { mode: signal('compact') } },
        {
          provide: UserService,
          useValue: { sessionId: signal(11), sessionUserId: signal(1) },
        },
        {
          provide: ConversationService,
          useValue: {
            navigationReady: signal(true),
            items: signal([{ threadId: 7, messageEndSeq: 10 }]),
          },
        },
      ],
    });
    nav = TestBed.inject(NavStateMachineService);
    route = TestBed.inject(DialogService);
    service = TestBed.inject(ThreadNavigationIntentService);
    lifecycle = TestBed.inject(SessionLifecycleService);
    lifecycle.publishIdentity(login);
    nav.openChat(7);
    TestBed.tick();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    history.replaceState(null, '', '/');
  });

  function threadIntent(
    session: LoginSessionId = login,
  ): ThreadNavigationIntent {
    return {
      target: { kind: 'thread', threadId: 7 },
      latestSeq: 8,
      loginSessionId: session,
      notificationId: 'n-1',
    };
  }

  it('opens the external chat at the notification ceiling and consumes the reply', () => {
    const acknowledge = reply();
    service.offer(threadIntent(), acknowledge);
    TestBed.tick();
    expect(nav.chatThreadId()).toBe(7);
    expect(nav.chatOpening()).toEqual({ threadId: 7, latestSeq: 8 });
    expect(acknowledge.consumed).toHaveBeenCalledOnce();
  });

  it.each(['friend-requests', 'group-join-requests'] as const)(
    'routes %s through the thread list and consumes the reply',
    async (kind) => {
      const acknowledge = reply();
      const intent: ThreadNavigationIntent =
        kind === 'friend-requests'
          ? { target: { kind }, loginSessionId: login, notificationId: 'n-1' }
          : {
              target: { kind, threadId: 7 },
              loginSessionId: login,
              notificationId: 'n-1',
            };
      service.offer(intent, acknowledge);
      TestBed.tick();
      // The friend-requests route loads the dialog module asynchronously.
      await vi.waitFor(() =>
        expect(acknowledge.consumed).toHaveBeenCalledOnce(),
      );
      if (kind === 'friend-requests') {
        // Friend requests retire the chat and open the dialog stack.
        expect(nav.workspacePage()).toBeUndefined();
      } else {
        expect(nav.chatThreadId()).toBe(7);
      }
    },
  );

  it('ignores intents from a different login session without consuming the reply', () => {
    const acknowledge = reply();
    service.offer(
      threadIntent(parseLoginSessionId('22222222-2222-4222-8222-222222222222')),
      acknowledge,
    );
    TestBed.tick();
    expect(acknowledge.consumed).not.toHaveBeenCalled();
  });

  it('ignores a retired reply capability without consuming it', () => {
    const acknowledge = reply(false);
    service.offer(threadIntent(), acknowledge);
    TestBed.tick();
    expect(acknowledge.consumed).not.toHaveBeenCalled();
  });
});
