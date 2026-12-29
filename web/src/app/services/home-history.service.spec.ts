import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { HomeHistory } from './home-history.service';
import { HomeLocationStrategy } from './home-location-strategy';
import { NavStateMachineService } from './nav-state.service';
import { UserService } from './user.service';

describe('Home command navigation', () => {
  let release: () => void;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: UserService, useValue: { sessionUserId: signal(null) } },
    ] });
  });
  afterEach(() => {
    release?.();
    history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('keeps Router deaf to same-document traversals only while Home is mounted', () => {
    const platform = {
      onPopState: vi.fn(),
      onHashChange: vi.fn(),
      pushState: vi.fn(),
      replaceState: vi.fn(),
      back: vi.fn(),
      forward: vi.fn(),
      getState: () => null,
      getBaseHrefFromDOM: () => '',
      pathname: '/',
      search: '',
      hash: '',
    };
    const strategy = TestBed.runInInjectionContext(
      () => new HomeLocationStrategy(platform as never, ''),
    );
    const router = vi.fn();
    strategy.onPopState(router as never);
    const dispatch = platform.onPopState.mock.calls[0][0] as (event: PopStateEvent) => void;
    const event = new PopStateEvent('popstate');
    dispatch(event);
    expect(router).toHaveBeenCalledOnce();
    const home = TestBed.inject(HomeHistory);
    release = home.mount(vi.fn());
    dispatch(event);
    expect(router).toHaveBeenCalledOnce();
    release();
    dispatch(event);
    expect(router).toHaveBeenCalledTimes(2);
  });

  it('opens the cold thread once, switches imperatively and restores the list on Back', () => {
    history.replaceState(null, '', '/chat/5');
    const nav = TestBed.inject(NavStateMachineService);
    const open = vi.spyOn(nav, 'openChat');
    const back = vi.fn(() => nav.closeChat());
    release = TestBed.inject(HomeHistory).mount(back);
    expect(nav.workspacePage()).toBeUndefined();
    nav.openHomeEntry('5');
    expect(open).toHaveBeenCalledExactlyOnceWith(5);
    nav.openWorkspacePage({ kind: 'chat', threadId: 8 });
    expect(location.pathname).toBe('/chat/8');
    history.replaceState(null, '', '/chat/5');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(back).toHaveBeenCalledOnce();
    expect(nav.workspacePage()).toBeUndefined();
    expect(location.pathname).toBe('/');
    expect(open).toHaveBeenCalledTimes(2);
    release();
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(back).toHaveBeenCalledOnce();
  });

  it('keeps a non-thread panel active and never opens invalid thread IDs', () => {
    const nav = TestBed.inject(NavStateMachineService);
    release = TestBed.inject(HomeHistory).mount(vi.fn());
    nav.openHomeEntry('2147483648');
    expect(nav.workspacePage()).toBeUndefined();
    nav.openChat(3);
    nav.openForward({ kind: 'forward', rootBundleId: 'a', bundleId: 'b',
      accessContext: { threadId: 3, seq: 1 } });
    expect(nav.workspacePage()?.kind).toBe('forward');
    expect(location.pathname).toBe('/');
  });
});
