import { TestBed } from '@angular/core/testing';
import { PLATFORM } from './platform-bridge';
import { clearBrowserMessageNotifications } from './browser-notification.adapter';
import {
  notificationDouble,
  registrationDouble,
  workerDouble,
} from './service-worker-test-doubles';
import { SOMS_NOTIF_MSG } from './sw-notif-protocol';

describe('browser notification cleanup', () => {
  const closeCurrent = vi.fn<() => void>();
  const closeOther = vi.fn<() => void>();
  const closeForeign = vi.fn<() => void>();
  const postMessage = vi.fn<(message: unknown) => void>();
  const getNotifications =
    vi.fn<ServiceWorkerRegistration['getNotifications']>();

  beforeEach(() => {
    vi.clearAllMocks();
    getNotifications.mockResolvedValue([
      notificationDouble('soms-thread-7', closeCurrent),
      notificationDouble('soms-thread-8', closeOther),
      notificationDouble('other-app', closeForeign),
    ]);
    vi.spyOn(navigator.serviceWorker, 'getRegistration').mockResolvedValue(
      registrationDouble({
        getNotifications,
        active: workerDouble(postMessage),
      }),
    );
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('resets worker state and clears all app cards, but not other notifications', async () => {
    await clearBrowserMessageNotifications();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: SOMS_NOTIF_MSG.RESET,
    });
    expect(postMessage.mock.invocationCallOrder[0]).toBeLessThan(
      getNotifications.mock.invocationCallOrder[0],
    );
    expect(closeCurrent).toHaveBeenCalledOnce();
    expect(closeOther).toHaveBeenCalledOnce();
    expect(closeForeign).not.toHaveBeenCalled();
  });

  it('waits for the projection lock before resetting or closing cards', async () => {
    let release!: () => void;
    const held = navigator.locks.request(
      'soms-notification-projection',
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    try {
      const clearing = TestBed.inject(PLATFORM).clearSessionNotifications();
      await vi.waitFor(async () => {
        const locks = await navigator.locks.query();
        expect(
          locks.pending?.some(
            (lock) => lock.name === 'soms-notification-projection',
          ),
        ).toBe(true);
      });
      expect(postMessage).not.toHaveBeenCalled();
      expect(getNotifications).not.toHaveBeenCalled();
      release();
      await clearing;
      expect(closeCurrent).toHaveBeenCalledOnce();
      expect(closeOther).toHaveBeenCalledOnce();
      expect(closeForeign).not.toHaveBeenCalled();
    } finally {
      release();
      await held;
    }
  });

  it('does not reset or enumerate the broader app-shell registration', async () => {
    vi.mocked(navigator.serviceWorker.getRegistration).mockResolvedValue(
      registrationDouble({
        scope: new URL('/', location.href).href,
        getNotifications,
        active: workerDouble(postMessage),
      }),
    );
    await TestBed.inject(PLATFORM).clearSessionNotifications();
    expect(navigator.serviceWorker.getRegistration).toHaveBeenCalledWith(
      new URL('/push/', location.href).href,
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(getNotifications).not.toHaveBeenCalled();
  });

  it('tolerates a missing push registration', async () => {
    vi.mocked(navigator.serviceWorker.getRegistration).mockResolvedValue(
      undefined,
    );
    await TestBed.inject(PLATFORM).clearSessionNotifications();
    expect(postMessage).not.toHaveBeenCalled();
    expect(getNotifications).not.toHaveBeenCalled();
  });

  it('still closes cards when the registration has no active worker', async () => {
    vi.mocked(navigator.serviceWorker.getRegistration).mockResolvedValue(
      registrationDouble({ getNotifications }),
    );
    await TestBed.inject(PLATFORM).clearSessionNotifications();
    expect(postMessage).not.toHaveBeenCalled();
    expect(closeCurrent).toHaveBeenCalledOnce();
    expect(closeOther).toHaveBeenCalledOnce();
    expect(closeForeign).not.toHaveBeenCalled();
  });

  it('cleans up without Web Locks when the browser lacks them', async () => {
    vi.stubGlobal('navigator', { serviceWorker: navigator.serviceWorker });
    await TestBed.inject(PLATFORM).clearSessionNotifications();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: SOMS_NOTIF_MSG.RESET,
    });
    expect(closeCurrent).toHaveBeenCalledOnce();
    expect(closeForeign).not.toHaveBeenCalled();
  });

  it('does nothing when service workers are unavailable', async () => {
    vi.stubGlobal('navigator', {});
    await TestBed.inject(PLATFORM).clearSessionNotifications();
    expect(postMessage).not.toHaveBeenCalled();
    expect(getNotifications).not.toHaveBeenCalled();
  });

  it('propagates cleanup failures to the lifecycle caller and permits a later retry', async () => {
    const failure = new Error('notification enumeration failed');
    getNotifications.mockRejectedValueOnce(failure);
    const platform = TestBed.inject(PLATFORM);
    await expect(platform.clearSessionNotifications()).rejects.toBe(failure);
    expect(closeCurrent).not.toHaveBeenCalled();
    await platform.clearSessionNotifications();
    expect(closeCurrent).toHaveBeenCalledOnce();
    expect(closeOther).toHaveBeenCalledOnce();
    expect(closeForeign).not.toHaveBeenCalled();
  });
});
