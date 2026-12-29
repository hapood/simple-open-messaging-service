import { ApplicationRef, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavStateMachineService } from './nav-state.service';
import { HomeHistory } from './home-history.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { UserService } from './user.service';

/** The state machine owns imperative selection; Home admission supplies the
 * entry thread ID and HomeHistory owns the mirrored address. */
describe('NavStateMachineService', () => {
  let svc: NavStateMachineService;
  let release: () => void;
  let sessionUserId: ReturnType<typeof signal<number | null>>;

  const mountHome = () => {
    release = TestBed.inject(HomeHistory).mount(() => svc.back());
  };

  beforeEach(() => {
    history.replaceState(null, '', '/');
    sessionUserId = signal<number | null>(null);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: UserService, useValue: { sessionUserId } },
      ],
    });
    svc = TestBed.inject(NavStateMachineService);
  });

  afterEach(() => {
    release?.();
    release = undefined as unknown as () => void;
    history.replaceState(null, '', '/');
  });

  describe('Home entry', () => {
    it('opens a valid cold thread once and mirrors the chat address', () => {
      mountHome();
      const before = svc.navigationRevision();
      svc.openHomeEntry('5');
      expect(svc.chatThreadId()).toBe(5);
      expect(location.pathname).toBe('/chat/5');
      expect(svc.navigationRevision()).toBeGreaterThan(before);
    });

    it.each([
      ['0', '/chat/0'],
      ['bad', '/chat/bad'],
      ['2147483648', '/chat/2147483648'],
      ['007', '/chat/007'],
      [null, '/'],
    ])('rejects entry %s and keeps the list address', (raw, cold) => {
      history.replaceState(null, '', cold);
      mountHome();
      svc.openHomeEntry(raw as string | null);
      expect(svc.chatThreadId()).toBeUndefined();
      expect(location.pathname).toBe('/');
    });

    it('does not touch history before Home mounts', () => {
      history.replaceState(history.state, '', '/chat/5');
      svc.openHomeEntry('5');
      expect(svc.chatThreadId()).toBe(5);
      expect(location.pathname).toBe('/chat/5');
    });
  });

  describe('imperative selection', () => {
    it('replaces the address when switching chats and restores the list on close', () => {
      mountHome();
      svc.openChat(3);
      expect(location.pathname).toBe('/chat/3');
      svc.openChat(4);
      expect(location.pathname).toBe('/chat/4');
      expect(svc.closeChat()).toBe(true);
      expect(svc.chatThreadId()).toBeUndefined();
      expect(location.pathname).toBe('/');
    });

    it('parks search per thread in tab mode and restores it on switch-back', () => {
      mountHome();
      svc.workspaceTabMode.set(true);
      svc.openChat(3);
      svc.openSearch();
      expect(svc.searchOpen()).toBe(true);
      svc.openChat(4);
      expect(svc.searchOpen()).toBe(false);
      svc.openChat(3);
      expect(svc.searchOpen()).toBe(true);
    });

    it('keeps a chatless detail page active with the list address', () => {
      mountHome();
      svc.openChat(3);
      svc.openForward({
        kind: 'forward',
        rootBundleId: 'root',
        bundleId: 'child',
        accessContext: { threadId: 3, seq: 7 },
      });
      expect(svc.chatThreadId()).toBeUndefined();
      expect(svc.workspacePage()?.kind).toBe('forward');
      expect(location.pathname).toBe('/');
    });

    it('back() peels a covering section before returning false at the list root', () => {
      svc.setTopSection('settings');
      expect(svc.back()).toBe(true);
      expect(svc.back()).toBe(false);
    });
  });

  describe('session end', () => {
    it('releases every layer and the chat address when the session ends', async () => {
      mountHome();
      svc.openChat(3);
      TestBed.inject(SessionLifecycleService).endSession();
      await Promise.resolve();
      expect(svc.chatThreadId()).toBeUndefined();
      expect(svc.searchOpen()).toBe(false);
      expect(location.pathname).toBe('/');
    });

    it('drops layers when the user id becomes null', async () => {
      mountHome();
      svc.openChat(3);
      sessionUserId.set(4);
      TestBed.inject(ApplicationRef).tick();
      expect(svc.chatThreadId()).toBe(3);
      sessionUserId.set(null);
      TestBed.inject(ApplicationRef).tick();
      expect(svc.chatThreadId()).toBeUndefined();
    });
  });
});
