import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService } from './auth.service';
import { BackgroundSyncService, type NotifStatus } from './background-sync.service';
import { NotificationPermissionService } from './notification-permission.service';

describe('NotificationPermissionService', () => {
  const originalSomsFcm = window.SomsFcm;
  const originalTauri = window.__TAURI_INTERNALS__;
  const originalUa = navigator.userAgent;

  let isLoggedIn: ReturnType<typeof signal<boolean>>;
  let notifStatus: ReturnType<typeof signal<NotifStatus>>;
  let refreshNotifStatus: ReturnType<typeof vi.fn>;
  let requestPermission: ReturnType<typeof vi.fn>;
  let notifPermRequested: boolean;

  function setAndroidNative(enabled: boolean) {
    if (enabled) {
      window.__TAURI_INTERNALS__ = {};
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Linux; Android 14)',
        configurable: true,
      });
    } else {
      delete window.__TAURI_INTERNALS__;
      Object.defineProperty(navigator, 'userAgent', {
        value: originalUa,
        configurable: true,
      });
    }
  }

  beforeEach(() => {
    isLoggedIn = signal(false);
    notifStatus = signal<NotifStatus>({ enabled: false, canRequest: true });
    refreshNotifStatus = vi.fn();
    requestPermission = vi.fn();
    notifPermRequested = false;
    setAndroidNative(true);
    window.SomsFcm = {
      getNotifPermRequested: () => notifPermRequested,
    } as NonNullable<Window['SomsFcm']>;

    TestBed.configureTestingModule({
      providers: [
        NotificationPermissionService,
        { provide: AuthService, useValue: { isLoggedIn } },
        {
          provide: BackgroundSyncService,
          useValue: {
            notifStatus,
            refreshNotifStatus,
            requestPermission,
          },
        },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    window.SomsFcm = originalSomsFcm;
    window.__TAURI_INTERNALS__ = originalTauri;
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUa,
      configurable: true,
    });
  });

  it('waits until both launch is ready and user is logged in before prompting once', () => {
    const service = TestBed.inject(NotificationPermissionService);
    TestBed.flushEffects();
    expect(requestPermission).not.toHaveBeenCalled();

    isLoggedIn.set(true);
    TestBed.flushEffects();
    expect(requestPermission).not.toHaveBeenCalled();

    service.markLaunchReady();
    TestBed.flushEffects();
    expect(refreshNotifStatus).toHaveBeenCalledTimes(1);
    expect(requestPermission).toHaveBeenCalledTimes(1);

    // Re-triggering login state in the same session does not prompt again.
    isLoggedIn.set(false);
    TestBed.flushEffects();
    isLoggedIn.set(true);
    TestBed.flushEffects();
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it('does not auto-prompt when already requested in device settings', () => {
    notifPermRequested = true;
    const service = TestBed.inject(NotificationPermissionService);
    isLoggedIn.set(true);
    service.markLaunchReady();
    TestBed.flushEffects();

    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('does not auto-prompt when notifications are already enabled', () => {
    notifStatus.set({ enabled: true, canRequest: false });
    const service = TestBed.inject(NotificationPermissionService);
    isLoggedIn.set(true);
    service.markLaunchReady();
    TestBed.flushEffects();

    expect(refreshNotifStatus).toHaveBeenCalledTimes(1);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('does not auto-prompt outside Android native shell', () => {
    setAndroidNative(false);
    const service = TestBed.inject(NotificationPermissionService);
    isLoggedIn.set(true);
    service.markLaunchReady();
    TestBed.flushEffects();

    expect(requestPermission).not.toHaveBeenCalled();
  });
});
