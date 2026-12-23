import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { HomeLifetime } from '../home-lifetime.service';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { createSessionCacheDescriptor } from '../session/session-identity';
import { registrationDouble, workerDouble } from '../service-worker-test-doubles';
import { SessionStore } from '../session/session-store';
import { SOMS_NOTIF_MSG } from '../sw-notif-protocol';
import { PLATFORM_PROVIDERS } from './platform-providers';

describe('browser feed execution', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('warns on Home admission only and uses a newly activated push worker on the next wake', async () => {
    const initial = await new SessionStore().initialize();
    const read = vi.spyOn(SessionStore.prototype, 'read').mockResolvedValue(initial);
    const session = createSessionCacheDescriptor();
    const sessions = TestBed.inject(SessionLifecycleService);
    sessions.publishIdentity(session.id);
    const lookup = vi.spyOn(navigator.serviceWorker, 'getRegistration').mockResolvedValue(undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const home = TestBed.inject(HomeLifetime);
    const wake = TestBed.runInInjectionContext(() => TestBed.inject(PLATFORM_PROVIDERS).browserFeedWake()!);
    await firstValueFrom(home.admit());
    expect(home.isReady()).toBe(true);
    await wake('STATE_FEED_UPDATED', { feedId: 3 });
    await wake('STATE_FEED_UPDATED', { feedId: 4 });
    expect(read).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    const post = vi.fn();
    lookup.mockResolvedValue(registrationDouble({ active: workerDouble(post) }));
    await wake('THREAD_FEED_UPDATED', { threadFeedEndId: 5 });
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: SOMS_NOTIF_MSG.SYNC,
      loginSessionId: session.id,
      targets: [{ stream: 'thread', feedId: 5 }],
    });
    const stale = wake('THREAD_FEED_UPDATED', { threadFeedEndId: 6 });
    sessions.abortSessionWork();
    await stale;
    expect(post).toHaveBeenCalledTimes(1);
    expect(home.isReady()).toBe(false);
  });
});
