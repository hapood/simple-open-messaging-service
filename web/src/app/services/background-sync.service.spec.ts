import { TestBed } from '@angular/core/testing';
import { BackgroundSyncService } from './background-sync.service';
import { PLATFORM, type PlatformFcm } from './platform-bridge';

/**
 * BackgroundSyncService unit tests — the Android background-delivery preference + status facade.
 *
 * The service is a thin, pure-logic adapter over the `SomsFcm` @JavascriptInterface: it seeds signals
 * (polling / FGS / FCM status / notification-permission status) from synchronous bridge reads at
 * construction and re-reads on demand. These tests pin the JSON parsing + the off-Android defaults
 * (absent/malformed bridge → benign defaults) so a Kotlin-side shape change can't silently corrupt the
 * Settings panel. No HttpClient / Worker / DI surface — drive `window.SomsFcm` and assert the signals.
 * Mirrors native-event.transport.spec.ts (no Angular TestBed, no fakeAsync — the re-read path under test
 * is synchronous; the 800ms timer in requestPermission is intentionally not exercised here).
 */

/** Install a controllable `window.SomsFcm` stub. Each field defaults to a value the service treats as
 *  "present"; set a return to undefined / a malformed string to exercise the defaulting paths. Records
 *  the request/open channel calls so those wiring assertions don't need timers. */
function installFakeFcm(initial: {
  notifStatus?: string | undefined;
  fcmStatus?: string | undefined;
  pollingEnabled?: boolean;
  fgsEnabled?: boolean;
}): {
  setNotif: (s: string | undefined) => void;
  setFcm: (s: string | undefined) => void;
  requestNotifs: () => number;
  openSettings: () => number;
  calls: Array<[string, unknown]>;
} {
  let notif: string | undefined = initial.notifStatus;
  let fcm: string | undefined = initial.fcmStatus;
  let reqN = 0;
  let openN = 0;
  const calls: Array<[string, unknown]> = [];
  (window as unknown as { SomsFcm: Record<string, unknown> }).SomsFcm = {
    getNotificationStatus: () => notif,
    getFcmStatus: () => fcm,
    getPollingEnabled: () => initial.pollingEnabled ?? true,
    getForegroundServiceEnabled: () => initial.fgsEnabled ?? true,
    requestNotificationPermission: () => {
      reqN++;
    },
    setPollingEnabled: (enabled: boolean) => {
      calls.push(['setPollingEnabled', enabled]);
    },
    setForegroundServiceEnabled: (enabled: boolean) => {
      calls.push(['setForegroundServiceEnabled', enabled]);
    },
    openNotificationSettings: () => {
      openN++;
    },
  };
  return {
    calls,
    setNotif: (s) => {
      notif = s;
    },
    setFcm: (s) => {
      fcm = s;
    },
    requestNotifs: () => reqN,
    openSettings: () => openN,
  };
}


const fcmBridge: PlatformFcm = new Proxy({} as PlatformFcm, {
  get: (_target, prop) => {
    if (typeof prop !== 'string') return undefined;
    return (...args: unknown[]) => {
      const bridge = (
        window as unknown as { SomsFcm?: Record<string, unknown> }
      ).SomsFcm;
      if (!bridge) throw new Error('SomsFcm bridge is absent');
      const method = bridge[prop];
      if (typeof method !== 'function')
        throw new Error(`SomsFcm.${prop} is not a function`);
      return method.apply(bridge, args);
    };
  },
});

describe('BackgroundSyncService', () => {
  // Restore the global after each test so a fake SomsFcm never leaks to specs that expect it absent
  // (mirrors native-event.transport.spec.ts).
  afterEach(() => {
    (window as unknown as { SomsFcm?: unknown }).SomsFcm = undefined;
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM, useValue: { fcm: fcmBridge } }],
    });
  });

  describe('notifStatus (system notification permission)', () => {
    it('reads valid JSON on refresh', () => {
      installFakeFcm({ notifStatus: '{"enabled":false,"canRequest":true}' });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      s.refreshNotifStatus();
      expect(s.notifStatus()).toEqual({ enabled: false, canRequest: true });
    });

    it('defaults to {enabled:true, canRequest:false} on malformed JSON (benign — panel is Android-only)', () => {
      installFakeFcm({ notifStatus: 'not-json' });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      s.refreshNotifStatus();
      expect(s.notifStatus()).toEqual({ enabled: true, canRequest: false });
    });

    it('defaults when getNotificationStatus returns undefined (bridge present, value unset)', () => {
      installFakeFcm({ notifStatus: undefined });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      s.refreshNotifStatus();
      expect(s.notifStatus()).toEqual({ enabled: true, canRequest: false });
    });

    it('defaults when the SomsFcm bridge is entirely absent (browser/desktop)', () => {
      // No installFakeFcm — window.SomsFcm stays undefined.
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      expect(s.notifStatus()).toEqual({ enabled: true, canRequest: false });
    });

    it('refreshNotifStatus re-reads after the native state changes', () => {
      const fake = installFakeFcm({
        notifStatus: '{"enabled":false,"canRequest":true}',
      });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      s.refreshNotifStatus();
      expect(s.notifStatus().enabled).toBe(false);
      fake.setNotif('{"enabled":true,"canRequest":false}');
      s.refreshNotifStatus();
      expect(s.notifStatus()).toEqual({ enabled: true, canRequest: false });
    });
  });

  describe('fcmStatus (FCM availability)', () => {
    it('refreshes asynchronous token results without assuming Play services are missing', () => {
      const fake = installFakeFcm({
        fcmStatus: JSON.stringify({
          hasToken: false,
          playServicesAvailable: true,
        }),
      });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      fake.setFcm(
        JSON.stringify({
          hasToken: false,
          playServicesAvailable: true,
          playServicesStatus: 'SUCCESS',
          tokenError: 'IOException',
        }),
      );
      s.refreshFcmStatus();
      expect(s.fcmStatus()).toMatchObject({
        hasToken: false,
        playServicesAvailable: true,
        tokenError: 'IOException',
      });
      fake.setFcm(
        JSON.stringify({ hasToken: true, playServicesAvailable: true }),
      );
      s.refreshFcmStatus();
      expect(s.fcmStatus().hasToken).toBe(true);
      expect(s.fcmStatus().tokenError).toBeNull();
    });

    it('reads valid JSON on refresh', () => {
      installFakeFcm({
        fcmStatus:
          '{"hasToken":true,"lastCheck":12345,"playServicesAvailable":true,"playServicesStatus":"SUCCESS","tokenError":null}',
      });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      s.refreshFcmStatus();
      expect(s.fcmStatus()).toEqual({
        hasToken: true,
        lastCheck: 12345,
        playServicesAvailable: true,
        playServicesStatus: 'SUCCESS',
        tokenError: null,
      });
    });

    it('defaults to {hasToken:false, lastCheck:0} on malformed JSON', () => {
      installFakeFcm({ fcmStatus: '<<<' });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      expect(s.fcmStatus()).toEqual({
        hasToken: false,
        lastCheck: 0,
        playServicesAvailable: false,
        playServicesStatus: 'UNKNOWN',
        tokenError: null,
      });
    });

    it('defaults when the bridge is absent', () => {
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      expect(s.fcmStatus()).toEqual({
        hasToken: false,
        lastCheck: 0,
        playServicesAvailable: false,
        playServicesStatus: 'UNKNOWN',
        tokenError: null,
      });
    });
  });

  describe('toggles (polling / FGS)', () => {
    it('defaults to enabled and writes changes through the bridge', () => {
      const fake = installFakeFcm({ pollingEnabled: true, fgsEnabled: true });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      expect(s.enabled()).toBe(true);
      expect(s.fgsEnabled()).toBe(true);

      s.setEnabled(false);
      s.setFgsEnabled(false);
      expect(fake.calls).toEqual([
        ['setPollingEnabled', false],
        ['setForegroundServiceEnabled', false],
      ]);
      expect(s.enabled()).toBe(false);
      expect(s.fgsEnabled()).toBe(false);
    });
  });

  describe('action channels', () => {
    it('requestPermission invokes the native requestNotificationPermission', () => {
      const fake = installFakeFcm({
        notifStatus: '{"enabled":false,"canRequest":true}',
      });
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      s.requestPermission();
      expect(fake.requestNotifs()).toBe(1);
      // The 800ms re-read timer is intentionally not awaited (zoneless; the re-read path is covered
      // by the refreshNotifStatus test above).
    });

    it('openSystemSettings invokes the native openNotificationSettings', () => {
      const fake = installFakeFcm({});
      const s = TestBed.runInInjectionContext(() => new BackgroundSyncService());
      s.openSystemSettings();
      expect(fake.openSettings()).toBe(1);
    });
  });
});
