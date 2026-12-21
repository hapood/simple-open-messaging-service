import { AppDataLifetime } from './app-data-lifetime.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { createSessionCacheDescriptor } from './session/session-identity';

describe('session invalidation signal', () => {
  it('emits a payload-free signal after retiring work and clearing identity', () => {
    const appData = new AppDataLifetime();
    const lifecycle = new SessionLifecycleService(appData);
    lifecycle.bindSession(createSessionCacheDescriptor().id);
    const retired = lifecycle.capture();
    const invalidated = vi.fn((value: void) => {
      expect(value).toBeUndefined();
      expect(retired.signal.aborted).toBe(true);
      expect(lifecycle.isCurrent(retired)).toBe(false);
      expect(lifecycle.capture().sessionId).toBeNull();
      expect(lifecycle.capture().signal.aborted).toBe(false);
    });
    lifecycle.invalidated$.subscribe(invalidated);
    lifecycle.invalidateSession();
    expect(invalidated).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(appData.signal.aborted).toBe(false);
    const next = lifecycle.capture();
    lifecycle.bindSession(createSessionCacheDescriptor().id);
    expect(lifecycle.capture().signal).toBe(next.signal);
    appData.end();
    expect(next.signal.aborted).toBe(true);
  });
});
