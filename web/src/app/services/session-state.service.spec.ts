import { TestBed } from '@angular/core/testing';
import { SessionStateService } from './session-state.service';

describe('SessionStateService admission', () => {
  afterEach(() => {
    document.cookie = 'logged_in=; Max-Age=0; Path=/';
  });

  it('treats a presence cookie as a restore hint, not an admitted account', () => {
    document.cookie = 'logged_in=1; Path=/';
    const state = TestBed.inject(SessionStateService);
    expect(state.hasBrowserSessionHint()).toBe(true);
    expect(state.session()).toBeNull();
    expect(state.account()).toBeUndefined();
    expect(state.isLoggedIn()).toBe(false);
  });

  it.each([
    { userId: 0, account: 'qifaio1', namespaceId: 0 },
    { userId: 7, account: '', namespaceId: 0 },
    { userId: 7, account: 'qifaio1', namespaceId: 1 },
  ])('never admits an invalid local account: %j', (account) => {
    const state = TestBed.inject(SessionStateService);
    expect(() => state.admit(account)).toThrow('Invalid session account');
    expect(state.session()).toBeNull();
    expect(state.loggedIn()).toBe(false);
  });

  it('publishes account identity and login state together, then clears both', () => {
    const state = TestBed.inject(SessionStateService);
    const account = { userId: 7, account: 'qifaio1', namespaceId: 0 };
    state.admit(account);
    expect(state.isLoggedIn()).toBe(true);
    expect(state.account()).toEqual(account);
    expect(Object.isFrozen(state.session())).toBe(true);
    expect(Object.isFrozen(state.account())).toBe(true);
    account.account = 'changed-outside-session';
    expect(state.account()?.account).toBe('qifaio1');
    state.clear();
    expect(state.isLoggedIn()).toBe(false);
    expect(state.account()).toBeUndefined();
    expect(state.session()).toBeNull();
  });
});
