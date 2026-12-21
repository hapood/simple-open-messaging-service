import { AppDataLifetime } from './app-data-lifetime.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import {
  createSessionCacheDescriptor,
  SessionSupersededError,
} from './session/session-identity';

describe('SessionLifecycleService renderer work ownership', () => {
  it('publishes identity without cancelling preparation or replacing its signal', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    const preparation = lifecycle.capture();
    const id = createSessionCacheDescriptor().id;
    lifecycle.publishIdentity(id);
    expect(lifecycle.capture().sessionId).toBe(id);
    expect(lifecycle.capture().signal).toBe(preparation.signal);
    expect(preparation.signal.aborted).toBe(false);
    expect(lifecycle.isCurrent(preparation)).toBe(true);
    const admitted = lifecycle.capture();
    lifecycle.publishIdentity(id);
    expect(lifecycle.capture()).toBe(admitted);
  });

  it('retires session work before emitting void invalidation without ending the app', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    lifecycle.publishIdentity(createSessionCacheDescriptor().id);
    const scope = lifecycle.capture();
    const invalidated = vi.fn((value: void) => {
      expect(value).toBeUndefined();
      expect(appData.signal.aborted).toBe(false);
      expect(scope.signal.aborted).toBe(true);
      expect(lifecycle.capture().sessionId).toBeNull();
      expect(lifecycle.isCurrent(scope)).toBe(false);
    });
    lifecycle.invalidated$.subscribe(invalidated);
    lifecycle.invalidateSession();
    expect(invalidated).toHaveBeenCalledOnce();
    expect(() => lifecycle.assertCurrent(scope)).toThrow(
      SessionSupersededError,
    );
    lifecycle.publishIdentity(createSessionCacheDescriptor().id);
    expect(lifecycle.isCurrent(lifecycle.capture())).toBe(true);
  });

  it('allows startup and failed-login transitions until an identity is admitted', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    lifecycle.invalidateSession();
    lifecycle.invalidateSession();
    expect(() => lifecycle.assertCanAuthenticate()).not.toThrow();
    const id = createSessionCacheDescriptor().id;
    lifecycle.publishIdentity(id);
    expect(() => lifecycle.assertCanAuthenticate()).toThrow(
      SessionSupersededError,
    );
    expect(() =>
      lifecycle.publishIdentity(createSessionCacheDescriptor().id),
    ).toThrow(SessionSupersededError);
    expect(lifecycle.capture().sessionId).toBe(id);
    lifecycle.invalidateSession();
    expect(() => lifecycle.assertCanAuthenticate()).not.toThrow();
    expect(appData.signal.aborted).toBe(false);
  });

  it('closes admission and cancels current work immediately on root teardown', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    const preparation = lifecycle.capture();
    const cancelled = vi.fn(() => {
      expect(() => lifecycle.assertCanAuthenticate()).toThrow(
        SessionSupersededError,
      );
      expect(() =>
        lifecycle.publishIdentity(createSessionCacheDescriptor().id),
      ).toThrow(SessionSupersededError);
    });
    preparation.signal.addEventListener('abort', cancelled);
    appData.ngOnDestroy();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(() => lifecycle.assertCurrent(preparation)).toThrow(
      SessionSupersededError,
    );
    lifecycle.invalidateSession();
    expect(lifecycle.capture().signal.aborted).toBe(true);
    expect(() => lifecycle.assertCanAuthenticate()).toThrow(
      SessionSupersededError,
    );
    appData.end();
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('starts closed when constructed after root termination', () => {
    const appData = new AppDataLifetime();
    appData.end();
    const lifecycle = new SessionLifecycleService(appData);
    expect(lifecycle.capture().signal.aborted).toBe(true);
    expect(lifecycle.isCurrent(lifecycle.capture())).toBe(false);
    expect(() => lifecycle.assertCanAuthenticate()).toThrow(
      SessionSupersededError,
    );
    expect(() =>
      lifecycle.publishIdentity(createSessionCacheDescriptor().id),
    ).toThrow(SessionSupersededError);
  });

  it('keeps in-memory reset notifications separate from cancellation and invalidation', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    lifecycle.publishIdentity(createSessionCacheDescriptor().id);
    const admitted = lifecycle.capture();
    const ended = vi.fn((value: void) => expect(value).toBeUndefined());
    const invalidated = vi.fn();
    lifecycle.ended$.subscribe(ended);
    lifecycle.invalidated$.subscribe(invalidated);
    lifecycle.endSession();
    expect(ended).toHaveBeenCalledOnce();
    expect(invalidated).not.toHaveBeenCalled();
    expect(lifecycle.capture()).toBe(admitted);
    expect(lifecycle.isCurrent(admitted)).toBe(true);
    appData.end();
    expect(ended).toHaveBeenCalledOnce();
    expect(invalidated).not.toHaveBeenCalled();
    lifecycle.invalidateSession();
    lifecycle.endSession();
    expect(invalidated).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledTimes(2);
    expect(lifecycle.capture().signal.aborted).toBe(true);
  });

  it('cannot revive even the same persistent UUID in an ended renderer', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    const id = createSessionCacheDescriptor().id;
    lifecycle.publishIdentity(id);
    appData.end();
    lifecycle.invalidateSession();
    expect(() => lifecycle.publishIdentity(id)).toThrow(SessionSupersededError);
    expect(lifecycle.capture().signal.aborted).toBe(true);
  });

  it('cancels pre-admission work independently and follows app termination', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    const first = lifecycle.capture();
    lifecycle.abortSessionWork();
    expect(first.signal.aborted).toBe(true);
    expect(appData.signal.aborted).toBe(false);
    expect(() =>
      lifecycle.publishIdentity(createSessionCacheDescriptor().id),
    ).toThrow(SessionSupersededError);
    lifecycle.invalidateSession();
    expect(lifecycle.capture().signal).not.toBe(first.signal);
    expect(lifecycle.capture().signal.aborted).toBe(false);
    lifecycle.publishIdentity(createSessionCacheDescriptor().id);
    appData.end();
    expect(lifecycle.isCurrent(lifecycle.capture())).toBe(false);
  });
});
