import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { UnreadAttentionService } from './unread-attention.service';
import { ConversationService } from './conversation.service';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';
import { SessionLifecycleService } from './session-lifecycle.service';
import { createSessionCacheDescriptor } from './session/session-identity';
import { ClientStorage } from './client-storage';
import { UserService } from './user.service';
import { WebPushService } from './web-push.service';
import { BrowserFeedCompletions } from './browser-feed-completions.service';
import { PLATFORM } from './platform-bridge';
import { DesktopBadgeService } from './desktop-badge.service';
import { ForegroundPresentation } from './foreground-presentation.service';

describe('UnreadAttentionService notification bridge', () => {
  const postMessage = vi.fn();
  const worker = vi.fn<() => Promise<{ active: { postMessage: typeof postMessage } }>>();
  const refreshCommittedStateFeed = vi.fn().mockResolvedValue(undefined);
  const clearSessionNotifications = vi.fn();
  let targets: Subject<{ target: { kind: 'thread'; threadId: number } }>;
  let stateCommitted: Subject<void>;

  beforeEach(() => {
    vi.clearAllMocks();
    targets = new Subject();
    stateCommitted = new Subject();
    worker.mockResolvedValue({ active: { postMessage } });
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: PLATFORM, useValue: { kind: 'browser', clearSessionNotifications } },
        { provide: UserService, useValue: { refreshCommittedStateFeed } },
        { provide: ClientStorage, useValue: { notificationTargetChanges$: targets } },
        { provide: BrowserFeedCompletions, useValue: { stateCommitted$: stateCommitted } },
        { provide: WebPushService, useValue: { worker } },
        { provide: ConversationService, useValue: { items: signal([]) } },
        { provide: ForegroundPresentation, useValue: { focused: signal(false) } },
        { provide: DesktopBadgeService, useValue: {} },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  for (const kind of ['browser', 'desktop', 'android']) {
    it(`leaves ${kind} notification cleanup to the session lifecycle`, () => {
      TestBed.overrideProvider(PLATFORM, {
        useValue: { kind, clearSessionNotifications },
      });
      TestBed.inject(UnreadAttentionService);
      const lifecycle = TestBed.inject(SessionLifecycleService);
      lifecycle.bindSession(createSessionCacheDescriptor().id);
      lifecycle.invalidateSession();
      TestBed.resetTestingModule();
      expect(clearSessionNotifications).not.toHaveBeenCalled();
      expect(worker).not.toHaveBeenCalled();
    });
  }

  it('relays target changes with the captured session identity', async () => {
    const lifecycle = TestBed.inject(SessionLifecycleService);
    const id = createSessionCacheDescriptor().id;
    lifecycle.bindSession(id);
    TestBed.inject(UnreadAttentionService);
    const target = { kind: 'thread', threadId: 7 } as const;
    targets.next({ target });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: SOMS_NOTIF_MSG.TARGET_CHANGED,
      loginSessionId: id,
      target,
    }));
  });

  it('refreshes committed browser state', () => {
    TestBed.inject(UnreadAttentionService);
    stateCommitted.next();
    expect(refreshCommittedStateFeed).toHaveBeenCalledOnce();
  });

  it('does not relay a worker registration completed after invalidation', async () => {
    let resolve!: (value: { active: { postMessage: typeof postMessage } }) => void;
    worker.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    TestBed.inject(UnreadAttentionService);
    targets.next({ target: { kind: 'thread', threadId: 7 } });
    TestBed.inject(SessionLifecycleService).invalidateSession();
    resolve({ active: { postMessage } });
    await Promise.resolve();
    expect(postMessage).not.toHaveBeenCalled();
  });
});
