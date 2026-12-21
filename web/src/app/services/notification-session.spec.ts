import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { injectPlatform } from './platform-bridge';
import {
  notificationDouble,
  registrationDouble,
} from './service-worker-test-doubles';

/** Session cleanup uses the platform directly; restoration is not a renderer wrapper. */
describe('platform session notification cleanup', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('resets desktop pending navigation without sending an epoch', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    vi.stubGlobal('__TAURI__', { core: { invoke } });
    await TestBed.runInInjectionContext(
      injectPlatform,
    ).clearSessionNotifications();
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'desktop_notifications_clear',
      { resetNavigation: true },
    );
  });

  it('clears browser notifications through the platform executor', async () => {
    const close = vi.fn();
    vi.spyOn(navigator.serviceWorker, 'getRegistration').mockResolvedValue(
      registrationDouble({
        scope: new URL('/push/', location.href).href,
        getNotifications: async () => [
          notificationDouble('soms-thread-7', close),
        ],
      }),
    );
    await TestBed.runInInjectionContext(
      injectPlatform,
    ).clearSessionNotifications();
    expect(close).toHaveBeenCalledOnce();
  });
});
