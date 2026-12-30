import { provideHttpClient, withXhr } from '@angular/common/http';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import '@angular/compiler';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import {
  AppDataLifetime,
  RESTART_APP_DOCUMENT,
} from './app-data-lifetime.service';
import { AppNavigationService } from './app-navigation.service';
import { AuthService } from './auth.service';
import { ThreadSendOutbox } from './thread-send-outbox.service';

import { BROWSER_SESSION } from './browser-session.service';
import { PushService } from './push.service';
import { ServerConfigurationWorkService } from './server-configuration-work.service';
import type { LogoutOperation } from './session/logout-operation';
import { SessionLifecycleService } from './session-lifecycle.service';
import { SessionStartupService } from './session-startup.service';
import { DatabaseRestorationError } from './session/database-restoration-error';
import { SessionSupersededError } from './session/session-identity';
import { ToastService } from './toast.service';
import { UserService } from './user.service';
import { WebPushService } from './web-push.service';

/**
 * AuthService NATIVE trusted-device storage — bridge-mock tests.
 *
 * The browser-path spec (auth.service.spec.ts) can't reach the native branches: isTauri() /
 * isAndroidNative() / tauriInvoke all read `window` globals at CALL time, so here we INSTALL those globals
 * (the Tauri IPC invoke, the Android SomsFcm bridge, the Android UA) and route them to spies. This verifies
 * the JS-side CONTRACT — each auth action reaches the RIGHT native backend with the right args, the trust
 * flag is plumbed, the boot keyring probe sets canTrust, and session tokens only reach the platform's
 * secure persistence and in-memory request transport.
 *
 * The token is NEVER held in JS (there is no `sessionToken` surface): login/restore HAND it to Rust
 * (`set_session_token` → ProxyState.token, always under Tauri — both desktop AND Android, since both route
 * /api/v1 through the `api_request` IPC) / Kotlin (`SomsFcm`) / the OS keyring, then drop it. Login state
 * in JS is the `loggedIn` boolean signal.
 *
 * What this does NOT cover: the native backends themselves (the Rust keyring commands, Kotlin
 * EncryptedSharedPreferences) and real cross-restart persistence — those need a desktop build / APK smoke.
 */
describe('AuthService (native trusted-device storage, bridge-mock)', () => {
  // The navigator UA is saved for afterEach (the test environment has no Tauri/SomsFcm globals natively,
  // so those are simply removed to keep other suites seeing isTauri()=false).
  let originalUserAgent: string;

  const decide = vi.fn<LogoutOperation['decide']>(async () => {
    throw new Error('Unexpected logout decision');
  });
  let svc: AuthService;
  let httpMock: HttpTestingController;
  let invokeSpy: Mock;
  // Spy on the toast so the keep-only keyring-write-failure test can assert the warn was surfaced.
  let toastWarn: Mock;

  /** Model the registered IPC commands explicitly; unknown commands must not silently succeed. */
  function makeInvokeSpy(
    opts: {
      keyringToken?: string | null;
      secureSetOk?: boolean;
      secureClearOk?: boolean;
      secureGetOk?: boolean;
    } = {},
  ): Mock {
    const {
      keyringToken = null,
      secureSetOk = true,
      secureClearOk = true,
      secureGetOk = true,
    } = opts;
    return vi
      .fn()
      .mockName('invoke')
      .mockImplementation(
        (
          cmd: string,
          args?: {
            sessionUuid?: string;
            account?: { userId: number; account: string; namespaceId: number };
          },
        ) => {
          if (cmd === 'native_db_begin_login')
            return Promise.resolve('11111111-2222-4d9e-af01-234567890abc');
          if (cmd === 'login_session_for_token')
            return Promise.resolve(
              keyringToken
                ? {
                    sessionUuid: '22222222-3333-4444-8555-666666666666',
                    account: { userId: 1, account: 'alice', namespaceId: 0 },
                  }
                : null,
            );
          if (cmd === 'set_session_token') {
            if (!args?.account)
              return Promise.reject('missing required key account');
            return Promise.resolve({
              sessionUuid: args.sessionUuid,
              account: args.account,
            });
          }
          if (cmd === 'try_logout')
            return Promise.resolve({ status: 'revoked' });
          if (cmd === 'logout_status')
            return Promise.resolve('awaitingRevocation');
          if (cmd === 'begin_logout') return Promise.resolve(undefined);
          if (cmd === 'secure_get_login')
            return secureGetOk
              ? Promise.resolve(
                  keyringToken
                    ? {
                        token: keyringToken,
                        sessionUuid: '22222222-3333-4444-8555-666666666666',
                      }
                    : null,
                )
              : Promise.reject(new Error('no secret service'));
          if (cmd === 'secure_set_token')
            return secureSetOk
              ? Promise.resolve(undefined)
              : Promise.reject(new Error('no secret service'));
          if (cmd === 'secure_clear_token')
            return secureClearOk
              ? Promise.resolve(undefined)
              : Promise.reject(new Error('keyring locked'));
          if (cmd === 'init_pick_origin')
            return Promise.resolve('https://native.example.test');
          if (cmd === 'cancel_pick_origin' || cmd === 'cancel_logout_attempt')
            return Promise.resolve(undefined);
          if (
            [
              'set_session_token',
              'clear_session_token',
              'native_db_validate_cache',
              'native_db_recreate_cache',
              'native_reset_frontend_storage',
              'desktop_notifications_clear',
              'finish_logout',
            ].includes(cmd)
          )
            return Promise.resolve(undefined);
          return Promise.reject(
            new Error(`Unexpected native IPC command: ${cmd}`),
          );
        },
      );
  }

  /** Install the desktop-Tauri globals so isTauri()=true and tauriInvoke routes to invokeSpy. */
  function desktopGlobals(
    opts: {
      keyringToken?: string | null;
      secureSetOk?: boolean;
      secureClearOk?: boolean;
      secureGetOk?: boolean;
    } = {},
  ): void {
    invokeSpy = makeInvokeSpy(opts);
    window.__TAURI_INTERNALS__ = {};
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: invokeSpy } });
  }

  /** Install the Android globals + UA so isAndroidNative()=true and the SomsFcm bridge is reachable. Also
   *  installs `__TAURI__.core.invoke` (Android now reaches `set_session_token` / `clear_session_token`). */
  function androidGlobals(storedToken: string | null): {
    set: Mock;
    get: Mock;
    pick: Mock;
    clear: Mock;
    getLoginSessionId: Mock<() => string | null>;
  } {
    invokeSpy = makeInvokeSpy({ keyringToken: storedToken });
    const set = vi.fn().mockName('setSessionToken');
    const clear = vi.fn().mockName('clearMessageNotifications');
    const get = vi
      .fn()
      .mockName('getSessionToken')
      .mockReturnValue(storedToken);
    const pick = vi
      .fn()
      .mockName('pickActiveOrigin')
      .mockReturnValue('http://lan.test');
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36',
      configurable: true,
    });
    window.__TAURI_INTERNALS__ = {}; // isTauri() true; isAndroidNative() = isTauri() && UA has "Android"
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: invokeSpy } });
    const getLoginSessionId = vi
      .fn<() => string | null>()
      .mockReturnValue(
        storedToken ? '22222222-3333-4444-8555-666666666666' : null,
      );
    const bridge = {
      setSessionToken: set,
      getSessionToken: get,
      getLoginSessionId,
      pickActiveOrigin: pick,
      clearMessageNotifications: clear,
    } satisfies Pick<
      NonNullable<Window['SomsFcm']>,
      | 'setSessionToken'
      | 'getSessionToken'
      | 'getLoginSessionId'
      | 'pickActiveOrigin'
      | 'clearMessageNotifications'
    >;
    Object.defineProperty(window, 'SomsFcm', {
      configurable: true,
      value: bridge,
    });
    return { set, get, pick, clear, getLoginSessionId };
  }

  /** Restore the process-wide globals/UA so the browser-path spec keeps seeing isTauri()=false. The test
   *  browser env has none of these surfaces natively, so each is removed unconditionally. */
  function restoreGlobals(): void {
    delete window.__TAURI_INTERNALS__;
    delete window.__TAURI__;
    delete window.SomsFcm;
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
  }

  /** The POST arrives on the next microtask (pickLoginOrigin defers it) — waitFor its arrival at
   *  the mock instead of sleeping, then answer it. */
  function loginRequest() {
    return vi.waitFor(() =>
      httpMock.expectOne((r) => /\/auth\/login$/.test(r.url)),
    );
  }

  beforeEach(() => {
    originalUserAgent = navigator.userAgent;
    toastWarn = vi.fn().mockName('warn');

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        AuthService,
        { provide: RESTART_APP_DOCUMENT, useValue: vi.fn() },
        {
          provide: ThreadSendOutbox,
          useValue: { clear: vi.fn().mockResolvedValue(undefined) },
        },
        // AuthService resolves i18n keys for its keyring-failure toasts; stub the translator (returns the key).
        {
          provide: TranslocoService,
          useValue: { translate: (k: string) => k },
        },
        {
          provide: ToastService,
          useValue: { warn: toastWarn, info: vi.fn().mockName('info') },
        },
        {
          provide: AppNavigationService,
          useValue: {
            redirect: vi.fn().mockName('redirect'),
            openSettings: () => {},
          },
        },
        {
          provide: PushService,
          useValue: {
            onLogin: vi.fn().mockName('onLogin'),
          },
        },
        {
          provide: WebPushService,
          useValue: {
            unsubscribe: vi.fn().mockResolvedValue(undefined),
            onLogin: vi.fn().mockName('onLogin'),
          },
        },
        // restoreSession() now awaits userService.restoreWebdb() (opens the per-user IDB before the router
        // resolves) — stub it as an async no-op. The IDB restore itself is covered by webdb/thread-store specs.
        {
          provide: BROWSER_SESSION,
          useValue: null,
        },
        {
          provide: UserService,
          useValue: {
            releaseSession: vi
              .fn()
              .mockName('releaseSession')
              .mockImplementation(async () =>
                TestBed.inject(SessionLifecycleService).invalidateSession(),
              ),
            restoreWebdb: vi
              .fn()
              .mockName('restoreWebdb')
              .mockResolvedValue(undefined),
          },
        },
      ],
    });
    svc = TestBed.inject(AuthService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    restoreGlobals();
  });

  /** Drive a password login with the given trust flag and await full activation: login() awaits
   *  activateSession BEFORE its observable emits (so ProxyState.token is populated first), making
   *  the emitted promise the deterministic whole-chain completion signal. */
  async function passwordLogin(token: string): Promise<void> {
    const done = firstValueFrom(
      svc.login({
        account: 'alice',
        password: 'pw',
      }),
    );
    (await loginRequest()).flush({
      code: 0,
      message: 'ok',
      data: {
        session_token: token,
        account: { userId: 1, account: 'alice', namespaceId: 0 },
      },
    });
    await done;
  }

  function useLoginIds(ids: readonly string[]): void {
    const invoke = invokeSpy.getMockImplementation();
    if (!invoke) throw new Error('native invoke mock is not installed');
    let next = 0;
    invokeSpy.mockImplementation(
      (command: string, args?: Record<string, unknown>) => {
        if (command === 'native_db_begin_login') {
          const id = ids[next++];
          if (!id) throw new Error('unexpected additional login preparation');
          return Promise.resolve(id);
        }
        return invoke(command, args);
      },
    );
  }

  it('does not start native authentication while server setup is visible', async () => {
    desktopGlobals();
    TestBed.inject(ServerConfigurationWorkService).begin();
    const result = await firstValueFrom(
      svc.login({ account: 'old', password: 'pw' }),
      { defaultValue: null },
    );
    expect(result).toBeNull();
    expect(invokeSpy).not.toHaveBeenCalledWith('native_db_begin_login');
    httpMock.expectNone((request) => /auth\/login$/.test(request.url));
  });

  it('opening server setup cancels the pending login and invalidates its existing work lease', async () => {
    desktopGlobals();
    const result = firstValueFrom(
      svc.login({ account: 'old', password: 'pw' }),
      { defaultValue: null },
    );
    const request = await loginRequest();
    const work = TestBed.inject(SessionLifecycleService).capture();
    TestBed.inject(ServerConfigurationWorkService).begin();
    expect(await result).toBeNull();
    expect(request.cancelled).toBe(true);
    expect(work.signal.aborted).toBe(true);
    expect(
      invokeSpy.mock.calls.some(([command]) => command === 'set_session_token'),
    ).toBe(false);
  });

  describe('immutable native authentication ownership', () => {
    const firstId = '11111111-2222-4d9e-af01-234567890abc';
    const nextId = '22222222-3333-4444-8555-666666666666';

    it('rejects an old response instead of installing its token under the successor UUID', async () => {
      desktopGlobals();
      useLoginIds([firstId, nextId]);
      const old = firstValueFrom(svc.login({ account: 'old', password: 'pw' }));
      const oldOutcome = old.then(
        () => null,
        (error: unknown) => error,
      );
      const oldRequest = await loginRequest();
      await passwordLogin('next-token');
      oldRequest.flush({
        code: 0,
        message: 'ok',
        data: {
          session_token: 'old-token',
          account: { userId: 1, account: 'alice', namespaceId: 0 },
        },
      });
      expect(await oldOutcome).toBeInstanceOf(SessionSupersededError);
      expect(invokeSpy).not.toHaveBeenCalledWith('set_session_token', {
        account: { userId: 1, account: 'alice', namespaceId: 0 },
        token: 'old-token',
        sessionUuid: nextId,
      });
      expect(
        invokeSpy.mock.calls.filter(
          ([command]) => command === 'set_session_token',
        ),
      ).toEqual([
        [
          'set_session_token',
          {
            account: { userId: 1, account: 'alice', namespaceId: 0 },
            token: 'next-token',
            sessionUuid: nextId,
          },
        ],
      ]);
      expect(TestBed.inject(SessionLifecycleService).capture().sessionId).toBe(
        nextId,
      );
      expect(svc.loggedIn()).toBe(true);
      expect(TestBed.inject(PushService).onLogin).toHaveBeenCalledTimes(1);
    });

    it('rejects an old IPC acknowledgement before persistence or renderer publication', async () => {
      desktopGlobals();
      useLoginIds([firstId, nextId]);
      const invoke = invokeSpy.getMockImplementation();
      if (!invoke) throw new Error('native invoke mock is not installed');
      let acknowledge!: () => void;
      const pending = new Promise<void>((resolve) => {
        acknowledge = resolve;
      });
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) => {
          if (
            command === 'set_session_token' &&
            args?.['token'] === 'old-token'
          )
            return pending;
          return invoke(command, args);
        },
      );
      const old = firstValueFrom(svc.login({ account: 'old', password: 'pw' }));
      const oldOutcome = old.then(
        () => null,
        (error: unknown) => error,
      );
      (await loginRequest()).flush({
        code: 0,
        message: 'ok',
        data: {
          session_token: 'old-token',
          account: { userId: 1, account: 'alice', namespaceId: 0 },
        },
      });
      await vi.waitFor(() =>
        expect(invokeSpy).toHaveBeenCalledWith('set_session_token', {
          account: { userId: 1, account: 'alice', namespaceId: 0 },
          token: 'old-token',
          sessionUuid: firstId,
        }),
      );
      await passwordLogin('next-token');
      acknowledge();
      expect(await oldOutcome).toBeInstanceOf(SessionSupersededError);
      expect(invokeSpy).not.toHaveBeenCalledWith('secure_set_token', {
        token: 'old-token',
        sessionUuid: firstId,
      });
      expect(TestBed.inject(SessionLifecycleService).capture().sessionId).toBe(
        nextId,
      );
      expect(svc.loggedIn()).toBe(true);
      expect(TestBed.inject(PushService).onLogin).toHaveBeenCalledTimes(1);
    });

    it('does not adopt or discard a delayed restoration result after a fresh login', async () => {
      desktopGlobals({ keyringToken: 'stored-token' });
      useLoginIds([nextId]);
      const invoke = invokeSpy.getMockImplementation();
      if (!invoke) throw new Error('native invoke mock is not installed');
      let finish!: (id: string) => void;
      const pending = new Promise<string>((resolve) => {
        finish = resolve;
      });
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) => {
          if (command === 'login_session_for_token') return pending;
          return invoke(command, args);
        },
      );
      const restoration = svc.restoreSession();
      await vi.waitFor(() =>
        expect(invokeSpy).toHaveBeenCalledWith('login_session_for_token', {
          token: 'stored-token',
          sessionUuid: nextId,
        }),
      );
      await passwordLogin('next-token');
      finish(firstId);
      await restoration;
      expect(invokeSpy).not.toHaveBeenCalledWith(
        'native_db_validate_cache',
        undefined,
      );
      expect(invokeSpy).not.toHaveBeenCalledWith(
        'secure_clear_token',
        undefined,
      );
      expect(invokeSpy).not.toHaveBeenCalledWith('set_session_token', {
        token: 'stored-token',
        sessionUuid: firstId,
      });
      expect(TestBed.inject(SessionLifecycleService).capture().sessionId).toBe(
        nextId,
      );
      expect(svc.loggedIn()).toBe(true);
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'native_reset_frontend_storage',
        ),
      ).toBe(false);
    });

    it('does not repair the successor cache when old validation fails late', async () => {
      desktopGlobals({ keyringToken: 'stored-token' });
      useLoginIds([nextId]);
      const invoke = invokeSpy.getMockImplementation();
      if (!invoke) throw new Error('native invoke mock is not installed');
      let fail!: (error: Error) => void;
      const pending = new Promise<void>((_, reject) => {
        fail = reject;
      });
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) => {
          if (command === 'secure_get_login')
            return Promise.resolve({ token: 'stored-token', sessionUuid: firstId });
          if (command === 'login_session_for_token')
            return Promise.resolve({
              sessionUuid: firstId,
              account: { userId: 1, account: 'alice', namespaceId: 0 },
            });
          if (command === 'native_db_validate_cache') return pending;
          return invoke(command, args);
        },
      );
      const restoration = svc.restoreSession();
      await vi.waitFor(() =>
        expect(invokeSpy).toHaveBeenCalledWith(
          'native_db_validate_cache',
          undefined,
        ),
      );
      await passwordLogin('next-token');
      fail(new Error('old cache unavailable'));
      await restoration;
      expect(invokeSpy.mock.calls.some(([cmd]) => cmd === 'native_db_recreate_cache')).toBe(false);
      expect(invokeSpy).not.toHaveBeenCalledWith('set_session_token', {
        token: 'stored-token',
        sessionUuid: firstId,
      });
      expect(TestBed.inject(SessionLifecycleService).capture().sessionId).toBe(
        nextId,
      );
      expect(svc.loggedIn()).toBe(true);
    });
  });

  describe('unowned native termination', () => {
    it.each(['desktop', 'android'] as const)(
      '%s refuses cleanup and restart after a null restoration snapshot',
      async (host) => {
        const android =
          host === 'android' ? androidGlobals('residual-token') : null;
        if (!android) desktopGlobals({ keyringToken: 'residual-token' });
        const invoke = invokeSpy.getMockImplementation();
        if (!invoke) throw new Error('native invoke mock is not installed');
        invokeSpy.mockImplementation(
          (command: string, args?: Record<string, unknown>) =>
            command === 'login_session_for_token'
              ? Promise.resolve(null)
              : invoke(command, args),
        );
        await svc.restoreSession();
        invokeSpy.mockClear();

        const first = svc.clearToken();
        expect(TestBed.inject(AppDataLifetime).signal.aborted).toBe(true);
        expect(svc.clearToken()).toBe(first);
        await expect(first).rejects.toThrow(
          'Native session termination requires an owned login UUID',
        );
        await expect(svc.clearToken()).rejects.toThrow(
          'Native session termination requires an owned login UUID',
        );
        expect(
          TestBed.inject(UserService).releaseSession,
        ).not.toHaveBeenCalled();
        expect(TestBed.inject(RESTART_APP_DOCUMENT)).not.toHaveBeenCalled();
        expect(invokeSpy).not.toHaveBeenCalled();
        if (android) {
          expect(window.SomsFcm).not.toHaveProperty('discardResidualToken');
          expect(android.set).not.toHaveBeenCalled();
          expect(android.clear).not.toHaveBeenCalled();
        }
        await expect(
          firstValueFrom(svc.login({ account: 'next', password: 'pw' })),
        ).rejects.toBeInstanceOf(SessionSupersededError);
      },
    );

    it('preserves renderer release failure during owned termination', async () => {
      desktopGlobals();
      await passwordLogin('old-token');
      invokeSpy.mockClear();
      const error = new Error('renderer release failed');
      vi.mocked(
        TestBed.inject(UserService).releaseSession,
      ).mockRejectedValueOnce(error);
      await expect(svc.clearToken()).rejects.toBe(error);
      await expect(svc.clearToken()).rejects.toBe(error);
      expect(invokeSpy).toHaveBeenCalledWith(
        'clear_session_token',
        expect.objectContaining({ sessionUuid: expect.any(String) }),
      );
      expect(TestBed.inject(RESTART_APP_DOCUMENT)).not.toHaveBeenCalled();
      expect(TestBed.inject(AppDataLifetime).signal.aborted).toBe(true);
    });
  });

  describe('desktop (Tauri) keyring path', () => {
    it.each([true, false])(
      'coalesces concurrent local termination through native completion (success=%s)',
      async (success) => {
        desktopGlobals();
        await passwordLogin('old-token');
        const invoke = invokeSpy.getMockImplementation()!;
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        invokeSpy.mockImplementation(
          (command: string, args?: Record<string, unknown>) => {
            if (command === 'clear_session_token')
              return new Promise<void>((yes, no) => {
                resolve = yes;
                reject = no;
              });
            return invoke(command, args);
          },
        );
        const first = svc.clearToken();
        const second = svc.clearToken();
        expect(second).toBe(first);
        expect(TestBed.inject(AppDataLifetime).signal.aborted).toBe(true);
        expect(TestBed.inject(RESTART_APP_DOCUMENT)).not.toHaveBeenCalled();
        expect(
          invokeSpy.mock.calls.filter(
            ([command]) => command === 'clear_session_token',
          ),
        ).toHaveLength(1);
        expect(
          invokeSpy.mock.calls.some(
            ([command]) => command === 'secure_clear_residual_token',
          ),
        ).toBe(false);
        if (success) resolve();
        else reject(new Error('native termination failed'));
        expect(await first).toBe(success);
        expect(await second).toBe(success);
        expect(await svc.clearToken()).toBe(success);
        expect(TestBed.inject(RESTART_APP_DOCUMENT)).toHaveBeenCalledTimes(
          success ? 1 : 0,
        );
        expect(
          invokeSpy.mock.calls.some(
            ([command]) => command === 'secure_clear_residual_token',
          ),
        ).toBe(false);
      },
    );

    it('retires an admitted restore after an unclassified transient read failure before restarting', async () => {
      desktopGlobals({ keyringToken: 'stored-token' });
      vi.mocked(TestBed.inject(UserService).restoreWebdb).mockRejectedValueOnce(
        new Error('temporary read failure'),
      );
      const invoke = invokeSpy.getMockImplementation()!;
      let finish!: () => void;
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) =>
          command === 'clear_session_token'
            ? new Promise<void>((resolve) => {
                finish = resolve;
              })
            : invoke(command, args),
      );
      const restore = svc.restoreSession();
      await vi.waitFor(() => expect(finish).toBeDefined());
      expect(TestBed.inject(AppDataLifetime).signal.aborted).toBe(true);
      expect(TestBed.inject(RESTART_APP_DOCUMENT)).not.toHaveBeenCalled();
      await expect(
        firstValueFrom(svc.login({ account: 'next', password: 'pw' })),
      ).rejects.toBeInstanceOf(SessionSupersededError);
      finish();
      await restore;
      expect(TestBed.inject(RESTART_APP_DOCUMENT)).toHaveBeenCalledOnce();
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'native_reset_frontend_storage',
        ),
      ).toBe(false);
      expect(svc.loggedIn()).toBe(false);
    });

    it('cancels data immediately and blocks all successor login before and after Rust cleanup', async () => {
      desktopGlobals();
      await passwordLogin('old-token');
      const lifetime = TestBed.inject(AppDataLifetime);
      const restart = TestBed.inject(RESTART_APP_DOCUMENT);
      const invoke = invokeSpy.getMockImplementation()!;
      let finish!: () => void;
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) =>
          command === 'finish_logout'
            ? new Promise<void>((resolve) => {
                finish = resolve;
              })
            : invoke(command, args),
      );
      const done = firstValueFrom(svc.logout(decide));
      expect(lifetime.signal.aborted).toBe(true);
      await expect(
        firstValueFrom(svc.login({ account: 'next', password: 'pw' })),
      ).rejects.toBeInstanceOf(SessionSupersededError);
      await vi.waitFor(() => expect(finish).toBeDefined());
      expect(restart).not.toHaveBeenCalled();
      finish();
      await done;
      expect(restart).toHaveBeenCalledOnce();
      await expect(
        firstValueFrom(svc.otpLogin({ account: 'next', code: 'code' })),
      ).rejects.toBeInstanceOf(SessionSupersededError);
      expect(
        invokeSpy.mock.calls.filter(
          ([command]) => command === 'native_db_begin_login',
        ),
      ).toHaveLength(1);
      httpMock.expectNone((r) => /auth\/(login|otp\/login)$/.test(r.url));
    });

    it('preserves notifications on cold restore and rejects replacement login in that renderer', async () => {
      desktopGlobals({ keyringToken: 'st-restored' });
      await svc.restoreSession();
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'desktop_notifications_clear',
        ),
      ).toBe(false);
      await expect(
        firstValueFrom(svc.login({ account: 'next', password: 'pw' })),
      ).rejects.toBeInstanceOf(SessionSupersededError);
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'native_db_begin_login',
        ),
      ).toBe(false);
      httpMock.expectNone((r) => /auth\/login$/.test(r.url));
    });
    it('a trusted login pushes the token to ProxyState and the keyring', async () => {
      desktopGlobals({ secureSetOk: true });
      await passwordLogin('st-trusted');
      expect(svc.loggedIn()).toBe(true);
      expect(
        invokeSpy.mock.calls.filter(
          ([command]) => command === 'set_session_token',
        ),
      ).toHaveLength(1);
      // Always under Tauri: set_session_token (ProxyState.token, so api_request injects the Bearer).
      expect(invokeSpy).toHaveBeenCalledWith('set_session_token', {
        account: { userId: 1, account: 'alice', namespaceId: 0 },
        token: 'st-trusted',
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
      // Trusted → persisted to the OS keyring.
      expect(invokeSpy).toHaveBeenCalledWith('secure_set_token', {
        token: 'st-trusted',
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
    });

    it('every desktop login persists to the keyring without plaintext storage', async () => {
      desktopGlobals();
      await passwordLogin('st-mem');
      expect(svc.loggedIn()).toBe(true);
      expect(invokeSpy).toHaveBeenCalledWith('set_session_token', {
        account: { userId: 1, account: 'alice', namespaceId: 0 },
        token: 'st-mem',
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
      expect(invokeSpy).toHaveBeenCalledWith('secure_set_token', {
        token: 'st-mem',
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
    });

    it('a keep-but-untrusted desktop login (e.g. the register flow) STILL persists to the keyring', async () => {
      // Mirrors register-page: isKeep true, trustDevice false → an untrusted (sliding) token that is STILL
      // persisted (survives restart). Persistence follows `keep`, not `trust`, so a freshly registered
      // desktop user is not logged out on every restart.
      desktopGlobals({ secureSetOk: true });
      const done = firstValueFrom(
        svc.login({
          account: 'newbie',
          password: 'pw',
        }),
      );
      (await loginRequest()).flush({
        code: 0,
        message: 'ok',
        data: {
          session_token: 'st-keep',
          account: { userId: 1, account: 'alice', namespaceId: 0 },
        },
      });
      await done;
      expect(svc.loggedIn()).toBe(true);
      expect(invokeSpy).toHaveBeenCalledWith('set_session_token', {
        account: { userId: 1, account: 'alice', namespaceId: 0 },
        token: 'st-keep',
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
      expect(invokeSpy).toHaveBeenCalledWith('secure_set_token', {
        token: 'st-keep',
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
    });

    it('clearToken clears the keyring + ProxyState.token + the login flag', async () => {
      desktopGlobals();
      await passwordLogin('st-x');
      await svc.clearToken();
      // secure_clear_token idempotently drops the keyring entry; clear_session_token drops ProxyState.token.
      expect(invokeSpy).toHaveBeenCalledWith('secure_clear_token', undefined);
      expect(invokeSpy).toHaveBeenCalledWith('clear_session_token', {
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
      expect(svc.loggedIn()).toBe(false);
    });

    it('clearToken resolves false when the keyring clear fails (so logout can surface a notice)', async () => {
      desktopGlobals({ secureClearOk: false });
      await passwordLogin('st-fail');
      const ok = await svc.clearToken();
      expect(ok).toBe(false);
      expect(svc.loggedIn()).toBe(false);
    });

    it('logout retains native credentials until Rust confirms revocation and finishes cleanup', async () => {
      desktopGlobals();
      await passwordLogin('st-logout');
      invokeSpy.mockClear();

      // Completion waits for resource release and the Rust-owned bounded revoke.
      await firstValueFrom(svc.logout(decide));

      expect(svc.loggedIn()).toBe(false);
      expect(invokeSpy).not.toHaveBeenCalledWith(
        'desktop_notifications_clear',
        {
          resetNavigation: true,
        },
      );
      const commands = invokeSpy.mock.calls.map(([command]) => command);
      expect(commands.indexOf('begin_logout')).toBeLessThan(
        commands.indexOf('finish_logout'),
      );
      expect(invokeSpy).toHaveBeenCalledWith('try_logout', undefined);
      expect(invokeSpy).toHaveBeenCalledWith('finish_logout', {
        localOnly: false,
      });
      expect(invokeSpy).toHaveBeenCalledWith('begin_logout', undefined);
      httpMock.expectNone((r) => /\/auth\/logout$/.test(r.url));
    });

    it('a keep-only (untrusted) login whose keyring write FAILS warns via toast but does NOT revoke or bounce', async () => {
      desktopGlobals({ secureSetOk: false }); // secure_set_token rejects
      // Keep-but-untrusted (e.g. the register flow): isKeep true, trustDevice false → a SLIDING token that IS
      // persisted (so it survives restart) — but the keyring write fails, downgrading it to memory-only.
      const done = firstValueFrom(
        svc.login({
          account: 'newbie',
          password: 'pw',
        }),
      );
      (await loginRequest()).flush({
        code: 0,
        message: 'ok',
        data: {
          session_token: 'st-keep',
          account: { userId: 1, account: 'alice', namespaceId: 0 },
        },
      });
      // The rejecting keyring write is caught inside activateSession (warn → toast), so login
      // still emits — `done` covers the whole failure-handling path too.
      await done;

      // No orphan to revoke (sliding token self-expires in 14d) and no bounce (the session is valid
      // in-memory) → /auth/logout is NOT called and the user stays logged in. Just a warn toast.
      httpMock.expectNone((r) => /\/auth\/logout$/.test(r.url));
      expect(svc.loggedIn()).toBe(true);
      expect(svc.isLoggedIn()).toBe(true);
      expect(toastWarn).toHaveBeenCalledWith('auth.notice.keepPersistFailed');
    });

    it('rejects unclassified pre-admission failure without clearing credentials or publishing login', async () => {
      desktopGlobals({ keyringToken: 'st-restored' });
      const invoke = invokeSpy.getMockImplementation()!;
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) => {
          if (command === 'set_session_token')
            return Promise.reject('activation unavailable');
          return invoke(command, args);
        },
      );
      await expect(svc.restoreSession()).rejects.toBe('activation unavailable');
      expect(svc.loggedIn()).toBe(false);
      expect(TestBed.inject(UserService).restoreWebdb).not.toHaveBeenCalled();
      expect(
        invokeSpy.mock.calls.some(
          ([command]) =>
            command === 'clear_session_token' ||
            command === 'secure_clear_token',
        ),
      ).toBe(false);
    });

    it('retires the Rust owner when renderer storage fails before UI admission', async () => {
      desktopGlobals({ keyringToken: 'st-restored' });
      vi.mocked(TestBed.inject(UserService).restoreWebdb).mockRejectedValueOnce(
        new Error('storage unavailable'),
      );
      await svc.restoreSession();
      expect(svc.loggedIn()).toBe(false);
      expect(invokeSpy).toHaveBeenCalledWith('clear_session_token', {
        sessionUuid: '22222222-3333-4444-8555-666666666666',
      });
      expect(
        TestBed.inject(SessionLifecycleService).capture().sessionId,
      ).toBeNull();
    });

    it('restoreSession admits the Rust owner before cache reads and publishes login afterward', async () => {
      desktopGlobals({ keyringToken: 'st-restored' });
      vi.mocked(TestBed.inject(UserService).restoreWebdb).mockImplementation(
        async () => {
          expect(invokeSpy).toHaveBeenCalledWith('set_session_token', {
            account: { userId: 1, account: 'alice', namespaceId: 0 },
            token: 'st-restored',
            sessionUuid: '22222222-3333-4444-8555-666666666666',
          });
          expect(svc.loggedIn()).toBe(false);
          expect(
            TestBed.inject(SessionLifecycleService).capture().sessionId,
          ).toBeNull();
        },
      );
      await svc.restoreSession();
      expect(svc.loggedIn()).toBe(true);
      expect(svc.isLoggedIn()).toBe(true);
      expect(invokeSpy).toHaveBeenCalledWith('set_session_token', {
        account: { userId: 1, account: 'alice', namespaceId: 0 },
        token: 'st-restored',
        sessionUuid: '22222222-3333-4444-8555-666666666666',
      });
    });

    it('waits for consent on v2 and revalidates without resetting login', async () => {
      desktopGlobals({ keyringToken: 'stored-token' });
      const invoke = invokeSpy.getMockImplementation()!;
      let validations = 0;
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) => {
          if (command === 'native_db_validate_cache' && ++validations === 1)
            return Promise.reject(
              'SESSION_DATABASE_ERROR:native cache schema version mismatch: expected 4, got 2',
            );
          return invoke(command, args);
        },
      );
      const startup = TestBed.inject(SessionStartupService);
      const restoring = svc.restoreSession();
      await vi.waitFor(() => expect(startup.databaseFailure()).toBe('version'));
      expect(
        invokeSpy.mock.calls.some(
          ([cmd]) => cmd === 'native_db_recreate_cache',
        ),
      ).toBe(false);
      startup.answerDatabase('rebuild');
      startup.answerDatabase('rebuild');
      await restoring;
      expect(
        invokeSpy.mock.calls.filter(
          ([cmd]) => cmd === 'native_db_recreate_cache',
        ),
      ).toEqual([
        [
          'native_db_recreate_cache',
          { sessionUuid: '22222222-3333-4444-8555-666666666666' },
        ],
      ]);
      expect(
        invokeSpy.mock.calls.some(
          ([cmd]) => cmd === 'native_reset_frontend_storage',
        ),
      ).toBe(false);
      expect(validations).toBe(2);
      expect(svc.loggedIn()).toBe(true);
      expect(startup.databaseRecovery()).toBeNull();
    });

    it('requires another decision after a failed repair and preserves the admitted UUID', async () => {
      desktopGlobals({ keyringToken: 'stored-token' });
      const invoke = invokeSpy.getMockImplementation()!;
      vi.mocked(TestBed.inject(UserService).restoreWebdb).mockRejectedValueOnce(
        new DatabaseRestorationError(new Error('cache read failed')),
      );
      let repairs = 0;
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) => {
          if (command === 'native_db_recreate_cache' && ++repairs === 1)
            return Promise.reject(new Error('database deletion blocked'));
          return invoke(command, args);
        },
      );
      const startup = TestBed.inject(SessionStartupService);
      const restoring = svc.restoreSession();
      await vi.waitFor(() =>
        expect(startup.databaseFailure()).toBe('structural'),
      );
      startup.answerDatabase('rebuild');
      await vi.waitFor(() =>
        expect(startup.databaseRecovery()?.retry).toBe(true),
      );
      expect(svc.loggedIn()).toBe(false);
      expect(repairs).toBe(1);
      startup.answerDatabase('rebuild');
      await restoring;
      expect(TestBed.inject(SessionLifecycleService).capture().sessionId).toBe(
        '22222222-3333-4444-8555-666666666666',
      );
      expect(svc.loggedIn()).toBe(true);
    });

    it.each(['logout'] as const)(
      'does not reset after an admitted restore is superseded by %s',
      async (action) => {
        desktopGlobals({ keyringToken: 'stored-token' });
        let fail!: (error: Error) => void;
        vi.mocked(TestBed.inject(UserService).restoreWebdb).mockReturnValueOnce(
          new Promise((_, reject) => {
            fail = reject;
          }),
        );
        const restoring = svc.restoreSession();
        await vi.waitFor(() =>
          expect(
            TestBed.inject(UserService).restoreWebdb,
          ).toHaveBeenCalledOnce(),
        );
        await firstValueFrom(svc.logout(decide));
        fail(new DatabaseRestorationError(new Error('old read failed')));
        await restoring;
        expect(
          invokeSpy.mock.calls.some(
            ([command]) => command === 'native_reset_frontend_storage',
          ),
        ).toBe(false);
        expect(svc.loggedIn()).toBe(false);
      },
    );

    it('waits for renderer release and native physical deletion before issuing first login', async () => {
      desktopGlobals();
      let release!: () => void;
      vi.mocked(
        TestBed.inject(UserService).releaseSession,
      ).mockImplementationOnce(() => {
        TestBed.inject(SessionLifecycleService).invalidateSession();
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      let deleted!: (id: string) => void;
      const invoke = invokeSpy.getMockImplementation()!;
      invokeSpy.mockImplementation(
        (command: string, args?: Record<string, unknown>) =>
          command === 'native_db_begin_login'
            ? new Promise<string>((resolve) => {
                deleted = resolve;
              })
            : invoke(command, args),
      );
      const signingIn = firstValueFrom(
        svc.login({ account: 'next', password: 'pw' }),
      );
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'native_db_begin_login',
        ),
      ).toBe(false);
      release();
      await vi.waitFor(() => expect(deleted).toBeDefined());
      httpMock.expectNone((r) => /auth\/login$/.test(r.url));
      deleted('11111111-2222-4d9e-af01-234567890abc');
      (await loginRequest()).flush({
        code: 0,
        data: {
          session_token: 'next-token',
          account: { userId: 1, account: 'alice', namespaceId: 0 },
        },
      });
      await signingIn;
      expect(svc.loggedIn()).toBe(true);
    });

    it('restoreSession with an empty keyring leaves the user logged out but canTrust true (keyring works)', async () => {
      desktopGlobals({ keyringToken: null });
      await svc.restoreSession();
      expect(svc.loggedIn()).toBe(false);
      expect(svc.isLoggedIn()).toBe(false);
    });

    it('keeps the startup gate closed when the keyring is unreachable and preserves storage', async () => {
      desktopGlobals({ secureGetOk: false });
      await expect(svc.restoreSession()).rejects.toThrow('no secret service');
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'native_reset_frontend_storage',
        ),
      ).toBe(false);
      expect(svc.loggedIn()).toBe(false);
    });
  });

  describe('Android EncryptedSharedPreferences path', () => {
    it('a login pushes the token to SomsFcm and ProxyState', async () => {
      const { set, clear } = androidGlobals(null);
      await passwordLogin('st-android');
      expect(svc.loggedIn()).toBe(true);
      expect(set).toHaveBeenCalledWith(
        'st-android',
        '11111111-2222-4d9e-af01-234567890abc',
      );
      // Native login preparation owns notification cleanup, never the renderer.
      expect(clear).not.toHaveBeenCalled();
      expect(invokeSpy).toHaveBeenCalledWith(
        'native_db_begin_login',
        undefined,
      );
      // Android now ALSO reaches set_session_token (ProxyState.token) — api_request runs on Android too.
      expect(invokeSpy).toHaveBeenCalledWith('set_session_token', {
        account: { userId: 1, account: 'alice', namespaceId: 0 },
        token: 'st-android',
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
    });

    it('retains secure credentials when native revocation awaits an explicit decision', async () => {
      const { set } = androidGlobals('st-revoking');
      invokeSpy.mockImplementation((cmd: string) =>
        cmd === 'login_session_for_token'
          ? Promise.reject(
              new Error(
                'native session revocation requires an explicit decision',
              ),
            )
          : Promise.resolve(undefined),
      );
      await expect(svc.restoreSession()).rejects.toThrow(
        'native session revocation requires an explicit decision',
      );
      expect(window.SomsFcm).not.toHaveProperty('discardResidualToken');
      expect(set).not.toHaveBeenCalled();
      expect(svc.loggedIn()).toBe(false);
      expect(
        invokeSpy.mock.calls.some(([command]) =>
          [
            'set_session_token',
            'clear_session_token',
            'secure_clear_token',
            'secure_clear_residual_token',
          ].includes(command),
        ),
      ).toBe(false);
    });

    it('a residual credential whose login was ended locally is neither restored nor cleared by the renderer', async () => {
      const { set } = androidGlobals('st-dead');
      invokeSpy.mockImplementation((cmd: string) =>
        cmd === 'login_session_for_token'
          ? Promise.resolve(null)
          : Promise.resolve(undefined),
      );
      await svc.restoreSession();
      expect(window.SomsFcm).not.toHaveProperty('discardResidualToken');
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'native_reset_frontend_storage',
        ),
      ).toBe(false);
      expect(set).not.toHaveBeenCalled();
      expect(svc.loggedIn()).toBe(false);
      expect(svc.isLoggedIn()).toBe(false);
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'set_session_token',
        ),
      ).toBe(false);
    });

    it('restoreSession validates the secure token and UUID pair before restoring Android', async () => {
      const { get, clear } = androidGlobals('st-cold');
      await svc.restoreSession();
      expect(get).toHaveBeenCalledTimes(1);
      expect(invokeSpy).toHaveBeenCalledWith('login_session_for_token', {
        token: 'st-cold',
        sessionUuid: '22222222-3333-4444-8555-666666666666',
      });
      expect(clear).not.toHaveBeenCalled();
      expect(svc.loggedIn()).toBe(true);
      expect(svc.isLoggedIn()).toBe(true);
    });

    it('does not admit or clear an unowned Android token without its secure UUID', async () => {
      const { getLoginSessionId } = androidGlobals('token-without-uuid');
      getLoginSessionId.mockReturnValue(null);
      await svc.restoreSession();
      expect(window.SomsFcm).not.toHaveProperty('discardResidualToken');
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'native_reset_frontend_storage',
        ),
      ).toBe(false);
      expect(
        invokeSpy.mock.calls.some(
          ([command]) => command === 'login_session_for_token',
        ),
      ).toBe(false);
      expect(TestBed.inject(UserService).restoreWebdb).not.toHaveBeenCalled();
      expect(svc.loggedIn()).toBe(false);
    });

    it('restoreSession with no stored token leaves the user logged out without blocking on network origin pick', async () => {
      const { pick } = androidGlobals(null);
      await svc.restoreSession();
      expect(pick).not.toHaveBeenCalled();
      expect(invokeSpy).not.toHaveBeenCalledWith('init_pick_origin', undefined);
      expect(svc.loggedIn()).toBe(false);
      expect(svc.isLoggedIn()).toBe(false);
    });

    it('keeps the startup gate closed when the Android credential bridge is missing', async () => {
      // The existing startup service catches rejection and retains the splash screen.
      // Do not expose login: starting authentication could delete the retained login cache.
      androidGlobals('st'); // sets UA Android + __TAURI_INTERNALS__
      delete window.SomsFcm; // bridge missing
      await expect(svc.restoreSession()).rejects.toThrow();
      expect(svc.loggedIn()).toBe(false);
    });

    it('clearToken calls SomsFcm.setSessionToken(null) + clears ProxyState.token', async () => {
      const { set } = androidGlobals('st-y');
      await passwordLogin('st-y');
      expect(await svc.clearToken()).toBe(true); // Android clear (SomsFcm sync JNI + clear_session_token) succeeds
      expect(set).toHaveBeenCalledWith(
        null,
        '11111111-2222-4d9e-af01-234567890abc',
      );
      expect(invokeSpy).toHaveBeenCalledWith('clear_session_token', {
        sessionUuid: '11111111-2222-4d9e-af01-234567890abc',
      });
      expect(svc.loggedIn()).toBe(false);
    });

    it('Android logout delegates credential cleanup to the shared Rust coordinator', async () => {
      const { set } = androidGlobals('st-logout');
      await passwordLogin('st-logout');

      set.mockClear();
      invokeSpy.mockClear();
      await firstValueFrom(svc.logout(decide));

      expect(set).not.toHaveBeenCalled();
      expect(invokeSpy).toHaveBeenCalledWith('begin_logout', undefined);
      expect(invokeSpy).toHaveBeenCalledWith('finish_logout', {
        localOnly: false,
      });
      const commands = invokeSpy.mock.calls.map(([command]) => command);
      expect(commands.indexOf('begin_logout')).toBeLessThan(
        commands.indexOf('try_logout'),
      );
      expect(commands.indexOf('try_logout')).toBeLessThan(
        commands.indexOf('finish_logout'),
      );
      expect(svc.loggedIn()).toBe(false);
    });
  });
});
