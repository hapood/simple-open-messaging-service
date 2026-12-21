import { GlobalDialogController } from './dialog-controller';
import { DialogRegistry } from './dialog-lifecycle';
import {
  ApplicationRef,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavStateMachineService } from './nav-state.service';
import { UserService } from './user.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import type { ConversationItem } from './model';

/** The nav state machine is the trickiest, most regression-prone logic in the shell — its `back()` layering
 *  and the section/reset methods have no compile-time guard, so these tests lock the invariants in. */
describe('NavStateMachineService', () => {
  let svc: NavStateMachineService;
  // The session-end effect watches UserService.sessionUserId; stubbed to a controllable signal so the
  // session-end reset tests can drive the id → null edge without instantiating the real UserService (and its
  // ClientStorage / ProfileRepository dependency chain). Starts null — the boot state — so existing tests
  // (which never end a session) are unaffected by the effect.
  let sessionUserId: ReturnType<typeof signal<number | null>>;

  beforeEach(() => {
    history.replaceState(null, '', '/');
    sessionUserId = signal<number | null>(null);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        NavStateMachineService,
        { provide: UserService, useValue: { sessionUserId } },
      ],
    });
    svc = TestBed.inject(NavStateMachineService);
  });

  afterEach(() => history.replaceState(null, '', '/'));

  it('captures a cold URL before initializer effects flush, without waiting for HELLO', () => {
    TestBed.resetTestingModule();
    history.replaceState(null, '', '/chat/5');
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: UserService, useValue: { sessionUserId } },
      ],
    });
    const nav = TestBed.inject(NavStateMachineService);
    // Simulate asynchronous session restoration before the root is constructed.
    TestBed.inject(ApplicationRef).tick();
    expect(nav.chatThreadId()).toBe(5);
    expect(location.pathname).toBe('/chat/5');
    sessionUserId.set(4);
    TestBed.inject(ApplicationRef).tick();
    expect(nav.chatThreadId()).toBe(5);
    // A newer explicit intent replaces bootstrap, never re-seeds from the URL.
    nav.openChat(8);
    TestBed.inject(ApplicationRef).tick();
    expect(location.pathname).toBe('/chat/8');
    TestBed.inject(SessionLifecycleService).endSession();
    TestBed.inject(ApplicationRef).tick();
    expect(nav.chatThreadId()).toBeUndefined();
    expect(location.pathname).toBe('/');
  });

  it('captures a scoped notification URL without opening it before session validation', () => {
    TestBed.resetTestingModule();
    history.replaceState(null, '', '/chat/5?notificationSessionId=31&latestSeq=13');
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: UserService, useValue: { sessionUserId } },
      ],
    });
    const nav = TestBed.inject(NavStateMachineService);
    expect(nav.chatThreadId()).toBeUndefined();
    expect(nav.bootstrapNotificationIntent).toEqual({
      source: 'web',
      id: 'bootstrap:31:thread:5',
      target: { kind: 'thread', threadId: 5 },
      latestSeq: 13,
      sessionId: 31,
    });
    TestBed.inject(ApplicationRef).tick();
    expect(location.pathname).toBe('/');
    expect(nav.bootstrapNotificationIntent).toMatchObject({ sessionId: 31 });
  });

  it.each([
    ['friend-requests', undefined],
    ['thread', 5],
    ['group-join-requests', 5],
  ])('captures query notification target %s', (kind, threadId) => {
    TestBed.resetTestingModule();
    history.replaceState(
      null,
      '',
      `/?notificationSessionId=31&notificationTarget=${kind}${threadId ? `&threadId=${threadId}` : ''}${kind === 'thread' ? '&latestSeq=13' : ''}`,
    );
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: UserService, useValue: { sessionUserId } },
      ],
    });
    const nav = TestBed.inject(NavStateMachineService);
    expect(nav.chatThreadId()).toBeUndefined();
    expect(nav.bootstrapNotificationIntent?.target).toEqual(
      threadId ? { kind, threadId } : { kind },
    );
  });

  it('dismisses descendants while retaining the same-thread surface and refresh target', () => {
    svc.openChat(7);
    svc.openSearch();
    svc.setTopSection('settings');
    svc.openSettingsCategory('account');
    const cancel = vi.fn(() => expect(svc.chatThreadId()).toBe(7));
    svc.pushPane({ kind: 'dialog', onResult: cancel });
    const home = vi.spyOn(svc, 'returnToThreadList');
    expect(svc.openExternalChat(7, 13)).toBe(true);
    expect(home).not.toHaveBeenCalled();
    expect(svc.chatOpening()).toEqual({ threadId: 7, latestSeq: 13 });
    const previousOpening = svc.chatOpening();
    expect(svc.openExternalChat(7, 13)).toBe(true);
    expect(svc.chatOpening()).not.toBe(previousOpening);
    expect(cancel).toHaveBeenCalledOnce();
    expect(svc.paneStack()).toEqual([]);
    expect(svc.settingsCategoryStack()).toEqual([]);
    expect(svc.topSection()).toBe('chats');
    expect(svc.searchOpen()).toBe(false);
    expect(svc.back()).toBe(false);
    expect(svc.chatThreadId()).toBe(7);
    svc.closeChat();
    expect(svc.chatThreadId()).toBeUndefined();
  });

  it.each([
    '/chat/0',
    '/chat/5?notificationTarget=friend-requests',
    '/?notificationSessionId=31&notificationTarget=group-join-requests',
    '/?notificationSessionId=31&notificationTarget=thread&threadId=bad',
    '/chat/5/extra',
    '/chat/9007199254740992',
    '/chat/5?notificationSessionId=',
  ])('does not seed an invalid cold thread URL %s', (path) => {
    TestBed.resetTestingModule();
    history.replaceState(null, '', path);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: UserService, useValue: { sessionUserId } },
      ],
    });
    expect(
      TestBed.inject(NavStateMachineService).chatThreadId(),
    ).toBeUndefined();
  });

  // Dialog ownership is separate from the top-level settings/section fallback.

  it('dispatches back to the top dialog without falling through when ignored', () => {
    svc.openChat(1);
    const id = svc.pushPane({ kind: 'dialog' });
    const requestBack = vi.fn();
    TestBed.inject(DialogRegistry).bind(id, result => svc.closePane(id, result)).register({ requestBack });
    expect(TestBed.inject(GlobalDialogController).handleBack()).toBe(true);
    expect(requestBack).toHaveBeenCalledOnce();
    expect(svc.paneStack()).toHaveLength(1);
    expect(svc.chatThreadId()).toBe(1);
  });

  it('lets the dialog explicitly close its exact reference', () => {
    const id = svc.pushPane({ kind: 'dialog' });
    const ref = TestBed.inject(DialogRegistry).bind(id, result => svc.closePane(id, result));
    ref.register({ requestBack: () => ref.close() });
    expect(TestBed.inject(GlobalDialogController).handleBack()).toBe(true);
    expect(svc.paneStack()).toHaveLength(0);
  });

  it('top-level back never reaches into panel search state', () => {
    svc.openChat(7);
    svc.openSearch();
    expect(svc.back()).toBe(false);
    expect(svc.searchOpen()).toBe(true);
    expect(svc.chatThreadId()).toBe(7); // chat still open
  });

  it('back() leaves a covering section before closing the preserved chat beneath it', () => {
    svc.openChat(3);
    svc.setTopSection('settings');
    expect(svc.back()).toBe(true);
    expect(svc.chatThreadId()).toBe(3);
    expect(svc.topSection()).toBe('chats');
    expect(svc.back()).toBe(false);
    expect(svc.chatThreadId()).toBe(3);
  });

  it('back() peels the Settings drill stack one level at a time (multi-level)', () => {
    svc.setTopSection('settings');
    svc.openSettingsCategory('a');
    svc.openSettingsCategory('b');
    expect(svc.settingsCategoryTop()).toBe('b'); // deepest on top
    expect(svc.back()).toBe(true);
    expect(svc.settingsCategoryTop()).toBe('a'); // peeled b → a
    expect(svc.topSection()).toBe('settings'); // still in the section
    expect(svc.back()).toBe(true);
    expect(svc.settingsCategoryTop()).toBeUndefined(); // peeled a → root
    expect(svc.topSection()).toBe('settings');
    expect(svc.back()).toBe(true);
    expect(svc.topSection()).toBe('chats'); // root → leave the section
  });

  it('back() returns false only at home (chats, nothing open)', () => {
    expect(svc.back()).toBe(false);
  });

  // ── setTopSection ──

  it('setTopSection clears the settings drill stack but keeps the open chat', () => {
    svc.openChat(5);
    svc.setTopSection('settings');
    svc.openSettingsCategory('devices');
    svc.setTopSection('profile');
    expect(svc.topSection()).toBe('profile');
    expect(svc.settingsCategoryTop()).toBeUndefined();
    expect(svc.chatThreadId()).toBe(5);
  });

  // ── resetAdaptiveTopSection (expanded-layout boundary) ──

  it('resetAdaptiveTopSection leaves the mobile section but preserves responsive chat layers', () => {
    svc.openChat(9);
    svc.setTopSection('settings');
    svc.openSettingsCategory('devices');
    svc.pushPane({ kind: 'dialog' });
    svc.openSearch();
    svc.resetAdaptiveTopSection();
    expect(svc.paneStack().length).toBe(1);
    expect(svc.searchOpen()).toBe(true);
    expect(svc.settingsCategoryTop()).toBeUndefined();
    expect(svc.topSection()).toBe('chats');
    expect(svc.chatThreadId()).toBe(9); // the anchor survives
  });

  // ── openChat / closeChat scope-clearing ──

  it('keeps search on the tab it was opened from', () => {
    svc.workspaceTabMode.set(true);
    svc.openChat(1);
    svc.openSearch();
    svc.openChat(2, { intent: 'switch' });
    expect(svc.searchOpen()).toBe(false);
    svc.openChat(1, { intent: 'switch' });
    expect(svc.searchOpen()).toBe(true);
  });

  it('openChat clears panes + search + aside on a thread switch', () => {
    svc.pushPane({ kind: 'dialog' });
    svc.openSearch();
    svc.openChat(2);
    expect(svc.paneStack().length).toBe(0);
    expect(svc.searchOpen()).toBe(false);
    expect(svc.chatThreadId()).toBe(2);
  });

  it('consumes a group-joined transition once and does not replay it', () => {
    svc.openChat(22, { transition: 'group-joined' });
    expect(svc.consumeChatTransition(22)).toBe('group-joined');
    expect(svc.consumeChatTransition(22)).toBe('standard');
  });

  it('does not leak a group-joined transition into a later ordinary open', () => {
    svc.openChat(22, { transition: 'group-joined' });
    svc.openChat(23);
    expect(svc.consumeChatTransition(22)).toBe('standard');
    expect(svc.consumeChatTransition(23)).toBe('standard');
  });

  it('closeChat clears panes/aside/search + chatThreadId', () => {
    svc.openChat(4);
    svc.pushPane({ kind: 'dialog' });
    svc.openSearch();
    svc.closeChat();
    expect(svc.chatThreadId()).toBeUndefined();
    expect(svc.paneStack().length).toBe(0);
    expect(svc.searchOpen()).toBe(false);
  });

  // ── session-end reset (logout / 401-bounce / account switch: sessionUserId → null) ──

  it('drops every nav layer when the session ends (sessionUserId → null)', () => {
    const tick = () => TestBed.inject(ApplicationRef).tick();
    // A logged-in user navigated somewhere before logging out: opened a chat, a chat-scoped aside, in-chat
    // search, drilled into Settings, opened a dialog, switched to the Profile mobile section.
    sessionUserId.set(5);
    tick();
    svc.openChat(123);
    svc.openSearch();
    svc.openSettingsCategory('devices');
    svc.pushPane({ kind: 'dialog' });
    svc.setTopSection('profile');

    // Logout → the session owner resets sessionUserId back to null → the effect fires the hard reset.
    sessionUserId.set(null);
    tick();

    expect(svc.topSection()).toBe('chats');
    expect(svc.chatThreadId()).toBeUndefined();
    expect(svc.searchOpen()).toBe(false);
    expect(svc.settingsCategoryStack()).toEqual([]);
    expect(svc.paneStack()).toEqual([]);
  });

  it('closes cached navigation on logout before HELLO identifies the session', () => {
    TestBed.inject(ApplicationRef).tick();
    expect(sessionUserId()).toBeNull();
    svc.openChat(39);
    svc.openSearch();
    svc.openSettingsCategory('devices');
    svc.pushPane({ kind: 'dialog' });
    svc.setTopSection('profile');

    TestBed.inject(SessionLifecycleService).endSession();

    expect(svc.chatThreadId()).toBeUndefined();
    expect(svc.searchOpen()).toBe(false);
    expect(svc.settingsCategoryStack()).toEqual([]);
    expect(svc.paneStack()).toEqual([]);
    expect(svc.topSection()).toBe('chats');
  });

  it('external navigation reveals Chats and preserves only the target thread layers', () => {
    svc.openChat(1);
    svc.openSearch();
    svc.pushPane({ kind: 'dialog' });
    svc.setTopSection('settings');
    const revision = svc.navigationRevision();
    expect(svc.openExternalChat(5)).toBe(true);
    expect(svc.topSection()).toBe('chats');
    expect(svc.chatThreadId()).toBe(5);
    expect(svc.navigationRevision()).toBeGreaterThan(revision);
    expect(svc.paneStack()).toEqual([]);
    expect(svc.searchOpen()).toBe(false);
  });

  it('manual open, close and non-chat sections advance navigation revision', () => {
    let revision = svc.navigationRevision();
    svc.openChat(1);
    expect(svc.navigationRevision()).toBeGreaterThan(revision);
    revision = svc.navigationRevision();
    svc.closeChat();
    expect(svc.navigationRevision()).toBeGreaterThan(revision);
    revision = svc.navigationRevision();
    svc.setTopSection('profile');
    expect(svc.navigationRevision()).toBeGreaterThan(revision);
    revision = svc.navigationRevision();
    svc.setTopSection('chats');
    expect(svc.navigationRevision()).toBeGreaterThan(revision);
  });

  it('does not reset on login or when the same id is re-emitted (reconnect HELLO)', () => {
    const tick = () => TestBed.inject(ApplicationRef).tick();
    sessionUserId.set(7);
    tick();
    svc.openChat(999);
    svc.setTopSection('settings');

    sessionUserId.set(7); // reconnect re-emits the same userId — must NOT tear down the open chat
    tick();

    expect(svc.chatThreadId()).toBe(999);
    expect(svc.topSection()).toBe('settings');
  });
});
