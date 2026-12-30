import {
  HTTP_INTERCEPTORS,
  HttpClient,
  HttpContext,
  provideHttpClient,
  withInterceptors,
  withInterceptorsFromDi,
  withXhr,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom, Observable } from 'rxjs';
import type { Mock } from 'vitest';
import { AuthInterceptor } from '../auth.interceptor';
import {
  DEFAULT_HTTP_RETRY_CONFIG,
  HTTP_RETRY_CONFIG,
  httpResilienceInterceptor,
} from '../http-resilience.interceptor';
import { REQUEST_SCOPE, RequestScope } from '../request-context';
import {
  AppDataLifetime,
  RESTART_APP_DOCUMENT,
} from './app-data-lifetime.service';
import { AppNavigationService } from './app-navigation.service';
import type { BrowserClientStorage } from './browser-client-storage';
import { AuthService } from './auth.service';
import { BusinessCode } from './biz-code';
import { BusinessHttp } from './business-http';
import { abortWork } from './session/abort-work';
import { sessionRequest } from './session/session-request';
import { BROWSER_SESSION } from './browser-session.service';
import { apiPrefix } from './constants';
import type { LogoutOperation } from './session/logout-operation';
import {
  notificationDouble,
  registrationDouble,
  workerDouble,
} from './service-worker-test-doubles';
import { SessionStartupService } from './session-startup.service';
import { DatabaseRestorationError } from './session/database-restoration-error';
import {
  LOGOUT_REQUEST_AUTHORITY,
  LogoutRequestAuthority,
} from './session/logout-request-authority';
import { SessionSupersededError } from './session/session-identity';

import { deleteDB } from 'idb';
import { PreferenceStore } from './preference-store.service';
import { PushService } from './push.service';
import { prepareTestSessionCache } from './session/session-cache.test-helper';
import { resetTestAppState } from './session/session-store.test-helper';
import { ToastService } from './toast.service';
import { UserService } from './user.service';
import { WebPushService } from './web-push.service';
import { provideClientStorage } from './client-storage.provider';
import { STATE_FEED_WORKER_FACTORY } from './platform/browser-storage-worker.provider';
import { ClientStorage } from './client-storage';

/**
 * AuthService session-token contract — BROWSER (pure-httpOnly) path.
 *
 * The native (Android/desktop) storage contract is covered by auth.service.native.spec.ts; this spec locks
 * down the headless-browser env (isTauri() false → client 'web'), where the session token lives in the
 * JS-unreadable httpOnly cookie the backend sets — JS NEVER holds it (XSS can't exfiltrate it). HttpTesting
 * Controller can't set cookies, so the presence-cookie-driven login state is simulated explicitly. Locked
 * down here:
 *  - login() sends `client:'web'` + a friendly `device` label + `trusted:false` (web can never be trusted);
 *    on success no token is held in JS (there is no sessionToken surface — the credential lives only in the
 *    httpOnly cookie);
 *  - logout() resolves the session from the httpOnly cookie (no JS token to send) and clears the presence
 *    cookie so isLoggedIn() flips at once;
 *  - revokeSession(id) sends `{ id }` by row id.
 */
describe('AuthService (session-token contract, browser path)', () => {
  let svc: AuthService;
  let httpMock: HttpTestingController;
  let closeNotification: Mock;
  let decision: Mock<LogoutOperation['decide']>;

  beforeEach(async () => {
    decision = vi.fn<LogoutOperation['decide']>().mockResolvedValue('localOnly');
    closeNotification = vi.fn();
    vi.spyOn(navigator.serviceWorker, 'getRegistration').mockResolvedValue(
      registrationDouble({
        scope: new URL('/push/', location.href).href,
        active: workerDouble(
          (
            _message: unknown,
            transfer?: Transferable[] | StructuredSerializeOptions,
          ) => {
            const port = Array.isArray(transfer)
              ? transfer[0]
              : transfer?.transfer?.[0];
            if (port instanceof MessagePort) port.postMessage({ ok: true });
          },
        ),
        getNotifications: async () => [
          notificationDouble('soms-thread-7', closeNotification),
        ],
      }),
    );
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(
          withXhr(),
          withInterceptorsFromDi(),
          withInterceptors([httpResilienceInterceptor]),
        ),
        { provide: HTTP_INTERCEPTORS, useClass: AuthInterceptor, multi: true },
        { provide: HTTP_RETRY_CONFIG, useValue: DEFAULT_HTTP_RETRY_CONFIG },
        provideHttpClientTesting(),
        AuthService,
        { provide: RESTART_APP_DOCUMENT, useValue: vi.fn() },
        provideClientStorage(),
        { provide: STATE_FEED_WORKER_FACTORY, useValue: () => null },
        // AuthService resolves i18n keys for its rare keyring-failure toasts; stub the translator (returns
        // the key) so the spec has no transloco-config dependency. The browser path never reaches those
        // toasts, but the constructor deps must still resolve.
        {
          provide: TranslocoService,
          useValue: { translate: (k: string) => k },
        },
        {
          provide: ToastService,
          useValue: {
            warn: vi.fn().mockName('warn'),
            info: vi.fn().mockName('info'),
          },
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
            unregister: vi.fn().mockName('unregister'),
          },
        },
        {
          provide: WebPushService,
          useValue: {
            unsubscribe: vi.fn().mockResolvedValue(undefined),
            onLogin: vi.fn().mockName('onLogin'),
            unregister: vi.fn().mockName('unregister'),
          },
        },
        {
          provide: UserService,
          useValue: {
            sessionProfile: () => undefined,
            resetSessionState: vi.fn(),
            restoreWebdb: vi
              .fn()
              .mockName('restoreWebdb')
              .mockResolvedValue(undefined),
          },
        },
      ],
    });
    await resetTestAppState();
    svc = TestBed.inject(AuthService);
    httpMock = TestBed.inject(HttpTestingController);
  });
  afterEach(async () => {
    try {
      await TestBed.inject(ClientStorage).close();
      for (const { name } of await indexedDB.databases()) {
        if (name?.startsWith('soms-session')) await deleteDB(name);
      }
      await resetTestAppState();
    } finally {
      try {
        await TestBed.inject(PreferenceStore).close();
      } finally {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
        // Clear any presence cookie a test set (document.cookie survives resetTestingModule).
        document.cookie = 'logged_in=; Max-Age=0; Path=/; SameSite=Strict';
      }
    }
  });

  it('login() sends client:web + a friendly device label; on the pure-httpOnly browser path no token is held in JS', async () => {
    expect(svc.isLoggedIn()).toBe(false); // no presence cookie before login
    // login() awaits activateSession BEFORE its observable emits — `done` is the deterministic
    // whole-chain completion signal (logout() and revokeSession() post directly, so they need no wait).
    const done = firstValueFrom(
      svc.login({ account: 'alice', password: 'pw' }),
    );
    // Even on the browser path pickLoginOrigin() defers the POST to the next microtask — waitFor
    // its arrival at the mock instead of sleeping.
    const req = await vi.waitFor(() =>
      httpMock.expectOne((r) => /\/auth\/login$/.test(r.url)),
    );
    expect(req.request.context.get(REQUEST_SCOPE)).toBe(
      RequestScope.Authentication,
    );
    expect(req.request.body.account).toBe('alice');
    // Headless browser test env → isTauri() false → client metadata is 'web'.
    expect(req.request.body.client).toBe('web');
    expect(req.request.body.trusted).toBeUndefined();
    expect(req.request.body.persistent).toBeUndefined();
    expect(typeof req.request.body.device).toBe('string');
    expect(req.request.body.device.length).toBeGreaterThan(0);

    req.flush({
      code: 0,
      message: 'ok',
      data: {
        session_token: 'st-1',
        account: { userId: 1, account: 'alice', namespaceId: 0 },
      },
    });
    await done;
    expect(closeNotification).toHaveBeenCalledTimes(1);
    // Pure-httpOnly browser: the token lives in the (JS-unreadable) httpOnly cookie the backend set — JS
    // NEVER holds it (there is no sessionToken surface at all). Login state rides the non-httpOnly
    // `logged_in` presence cookie, which HttpTestingController doesn't set, so isLoggedIn() stays false
    // until we simulate the backend setting it.
    expect(svc.isLoggedIn()).toBe(true);
    document.cookie = 'logged_in=1; Path=/';
    expect(svc.isLoggedIn()).toBe(true);
  });

  it('actively aborts ordinary HTTP without success completion or auth bounce', () => {
    const error = vi.fn();
    const complete = vi.fn();
    const next = vi.fn();
    const bounce = vi.spyOn(svc, 'redoLoginAuth');
    TestBed.inject(BusinessHttp)
      .withWork((http) => http.get('/api/v1/data'))
      .subscribe({ error, complete, next });
    const request = httpMock.expectOne('/api/v1/data');
    TestBed.inject(AppDataLifetime).end();
    expect(request.cancelled).toBe(true);
    expect(error).toHaveBeenCalledWith(expect.any(SessionSupersededError));
    expect(complete).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(bounce).not.toHaveBeenCalled();
  });

  it('actively unsubscribes a retry delay on runtime termination', () => {
    const stopped = vi.fn();
    const retry = TestBed.inject(HTTP_RETRY_CONFIG);
    vi.spyOn(retry, 'retryDelay').mockReturnValue(
      new Observable(() => stopped),
    );
    const error = vi.fn();
    TestBed.inject(BusinessHttp)
      .withWork((http) => http.get('/api/v1/data'))
      .subscribe({ error });
    httpMock
      .expectOne('/api/v1/data')
      .flush(
        { code: BusinessCode.RATE_LIMITED },
        { status: 429, statusText: 'Limited' },
      );
    expect(stopped).not.toHaveBeenCalled();
    TestBed.inject(AppDataLifetime).end();
    expect(stopped).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith(expect.any(SessionSupersededError));
    httpMock.expectNone('/api/v1/data');
  });

  it('cancels cleanup by its own bounded authority while app data is already ended', () => {
    TestBed.inject(AppDataLifetime).end();
    const owner = new AbortController();
    const authority = new LogoutRequestAuthority(owner.signal);
    const context = new HttpContext()
      .set(REQUEST_SCOPE, RequestScope.Authentication)
      .set(LOGOUT_REQUEST_AUTHORITY, authority);
    const error = vi.fn();
    const complete = vi.fn();
    TestBed.inject(HttpClient)
      .post(`${apiPrefix()}/auth/logout`, {}, { context })
      .pipe(abortWork(authority.signal))
      .subscribe({ error, complete });
    const request = httpMock.expectOne(`${apiPrefix()}/auth/logout`);
    expect(request.cancelled).toBe(false);
    owner.abort();
    expect(request.cancelled).toBe(true);
    expect(error).toHaveBeenCalledWith(expect.any(SessionSupersededError));
    expect(complete).not.toHaveBeenCalled();
  });

  it('permits owned logout cleanup but rejects authentication and business commands after runtime end', async () => {
    const browser = TestBed.inject(BROWSER_SESSION)!;
    await browser.authenticate((signal) => browser.activate(signal, {
      userId: 1, account: 'alice', namespaceId: 0,
    }));
    TestBed.inject(AppDataLifetime).end();
    await expect(
      firstValueFrom(svc.login({ account: 'alice', password: 'pw' })),
    ).rejects.toBeInstanceOf(SessionSupersededError);
    await expect(firstValueFrom(svc.getSessions())).rejects.toBeInstanceOf(SessionSupersededError);
    httpMock.expectNone(() => true);

    const logout = firstValueFrom(svc.logout(decision));
    const request = await vi.waitFor(() => httpMock.expectOne(`${apiPrefix()}/auth/logout`));
    const authority = request.request.context.get(LOGOUT_REQUEST_AUTHORITY);
    expect(authority).toBeInstanceOf(LogoutRequestAuthority);
    if (!authority) throw new Error('Logout must carry an independent authority');
    expect(authority.signal.aborted).toBe(false);
    request.flush({ code: 0, message: 'ok' });
    await logout;
    expect(TestBed.inject(RESTART_APP_DOCUMENT)).toHaveBeenCalledOnce();

    const ended = new AbortController();
    ended.abort();
    await expect(sessionRequest(
      TestBed.inject(HttpClient).post(`${apiPrefix()}/auth/logout`, {}),
      ended.signal,
    )).rejects.toBeInstanceOf(SessionSupersededError);
    httpMock.expectNone(() => true);
  });

  it('logout() resolves the session from the httpOnly cookie (no JS token to send) and clears the presence cookie', async () => {
    // Simulate a logged-in browser: the backend set the `logged_in` presence cookie at login; the session
    // token is JS-unreadable (httpOnly), so logout identifies the session via the cookie, not a JS-held token.
    document.cookie = 'logged_in=1; Path=/';
    expect(svc.isLoggedIn()).toBe(false);

    await TestBed.inject(BROWSER_SESSION)!.authenticate((signal) =>
      TestBed.inject(BROWSER_SESSION)!.activate(signal, {
        userId: 1,
        account: 'alice',
        namespaceId: 0,
      }),
    );
    const done = firstValueFrom(svc.logout(decision));
    expect(TestBed.inject(AppDataLifetime).signal.aborted).toBe(true);
    expect(TestBed.inject(WebPushService).unsubscribe).not.toHaveBeenCalled();
    const req = await vi.waitFor(() =>
      httpMock.expectOne((r) => /\/auth\/logout$/.test(r.url)),
    );
    // The logout body carries NO token — JS never holds one. The backend resolves the session from the
    // httpOnly cookie (browser) / Bearer (native). No refresh token (single session-token model).
    expect(req.request.body.sessionToken).toBeUndefined();
    expect(req.request.body.refreshToken).toBeUndefined();
    req.flush({ code: 0, message: 'ok' });
    await done;
    expect(TestBed.inject(WebPushService).unsubscribe).toHaveBeenCalledOnce();
    expect(decision).not.toHaveBeenCalled();
    expect(TestBed.inject(RESTART_APP_DOCUMENT)).toHaveBeenCalledOnce();

    // Presence is cleared only after revocation and local cleanup finish.
    expect(svc.isLoggedIn()).toBe(false);
  });

  it('waits for explicit local-only consent after HTTP failure before unsubscribing', async () => {
    const browser = TestBed.inject(BROWSER_SESSION)!;
    await browser.authenticate((signal) =>
      browser.activate(signal, { userId: 1, account: 'alice', namespaceId: 0 }),
    );
    document.cookie = 'logged_in=1; Path=/';
    let decide!: (choice: 'localOnly') => void;
    decision.mockImplementation(
      () =>
        new Promise((resolve) => {
          decide = resolve;
        }),
    );
    const done = firstValueFrom(svc.logout(decision));
    const duplicate = firstValueFrom(svc.logout(decision));
    const req = await vi.waitFor(() =>
      httpMock.expectOne((r) => /\/auth\/logout$/.test(r.url)),
    );
    req.flush({}, { status: 503, statusText: 'Service Unavailable' });
    await vi.waitFor(() => expect(decision).toHaveBeenCalledOnce());
    expect(decision).toHaveBeenCalledWith({
      status: 'httpFailure',
      status_code: 503,
    });
    expect(document.cookie).toContain('logged_in=1');
    expect(TestBed.inject(WebPushService).unsubscribe).not.toHaveBeenCalled();
    decide('localOnly');
    await Promise.all([done, duplicate]);
    expect(TestBed.inject(WebPushService).unsubscribe).toHaveBeenCalledOnce();
    expect(document.cookie).not.toContain('logged_in=1');
  });

  it('sends another revocation only after an explicit retry decision', async () => {
    const browser = TestBed.inject(BROWSER_SESSION)!;
    await browser.authenticate((signal) =>
      browser.activate(signal, { userId: 1, account: 'alice', namespaceId: 0 }),
    );
    document.cookie = 'logged_in=1; Path=/';
    let decide!: (choice: 'retry') => void;
    decision.mockImplementation(
      () =>
        new Promise((resolve) => {
          decide = resolve;
        }),
    );
    const done = firstValueFrom(svc.logout(decision));
    const first = await vi.waitFor(() =>
      httpMock.expectOne((r) => /\/auth\/logout$/.test(r.url)),
    );
    first.flush({}, { status: 503, statusText: 'Service Unavailable' });
    await vi.waitFor(() => expect(decision).toHaveBeenCalledOnce());
    httpMock.expectNone((r) => /\/auth\/logout$/.test(r.url));
    expect(TestBed.inject(WebPushService).unsubscribe).not.toHaveBeenCalled();
    decide('retry');
    const retry = await vi.waitFor(() =>
      httpMock.expectOne((r) => /\/auth\/logout$/.test(r.url)),
    );
    retry.flush({ code: 0, message: 'ok' });
    await done;
    expect(decision).toHaveBeenCalledOnce();
    expect(TestBed.inject(WebPushService).unsubscribe).toHaveBeenCalledOnce();
    expect(document.cookie).not.toContain('logged_in=1');
  });

  it('waits for local handles to close before remote logout', async () => {
    document.cookie = 'logged_in=1; Path=/';
    await TestBed.inject(BROWSER_SESSION)!.authenticate((signal) =>
      TestBed.inject(BROWSER_SESSION)!.activate(signal, {
        userId: 1,
        account: 'alice',
        namespaceId: 0,
      }),
    );
    let finishCacheClear!: () => void;
    const cacheClear = new Promise<void>((resolve) => {
      finishCacheClear = resolve;
    });
    vi.spyOn(TestBed.inject(ClientStorage), 'close').mockReturnValueOnce(
      cacheClear,
    );
    const exited = vi.fn().mockName('exited');

    svc.logout(decision).subscribe(exited);

    expect(exited).not.toHaveBeenCalled();
    httpMock.expectNone((request) => /\/auth\/logout$/.test(request.url));

    finishCacheClear();
    const request = await vi.waitFor(() =>
      httpMock.expectOne((request) => /\/auth\/logout$/.test(request.url)),
    );
    request.flush({ code: 0, message: 'ok' });
    await vi.waitFor(() => expect(exited).toHaveBeenCalledTimes(1));
    expect(svc.isLoggedIn()).toBe(false);
  });

  it('stays signed out and reports local resource release failure', async () => {
    document.cookie = 'logged_in=1; Path=/';
    await TestBed.inject(BROWSER_SESSION)!.authenticate((signal) =>
      TestBed.inject(BROWSER_SESSION)!.activate(signal, {
        userId: 1,
        account: 'alice',
        namespaceId: 0,
      }),
    );
    vi.spyOn(TestBed.inject(ClientStorage), 'close').mockRejectedValueOnce(
      new Error('cache busy'),
    );

    await expect(firstValueFrom(svc.logout(decision))).rejects.toThrow('cache busy');
    expect(TestBed.inject(ToastService).warn).not.toHaveBeenCalled();
    expect(decision).not.toHaveBeenCalled();

    // Failure before revocation must preserve the credential and avoid remote dispatch.
    expect(document.cookie).toContain('logged_in=1');
    httpMock.expectNone((request) => /\/auth\/logout$/.test(request.url));
  });

  it('repairs only the cache after consent and retains the browser login', async () => {
    await prepareTestSessionCache();
    document.cookie = 'logged_in=1; Path=/';
    const restore = vi.mocked(TestBed.inject(UserService).restoreWebdb);
    restore.mockRejectedValueOnce(new DatabaseRestorationError(new Error('missing cache')));
    const recreate = vi.spyOn(
      TestBed.inject(ClientStorage) as BrowserClientStorage,
      'recreateSessionCache',
    );
    const startup = TestBed.inject(SessionStartupService);
    const pending = svc.restoreSession();
    await vi.waitFor(() => expect(startup.databaseRecovery()).toMatchObject({
      kind: 'structural', scope: 'cache', rebuilding: false,
    }));
    expect(recreate).not.toHaveBeenCalled();
    startup.answerDatabase('rebuild');
    await pending;

    expect(recreate).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(startup.databaseRecovery()).toBeNull();
    expect(TestBed.inject(AppNavigationService).redirect).not.toHaveBeenCalled();
    httpMock.expectNone((request) => /\/auth\/logout$/.test(request.url));
    expect(document.cookie).toContain('logged_in=1');
    expect(svc.isLoggedIn()).toBe(true);
  });

  it('propagates unclassified cache errors without offering frontend reset', async () => {
    await prepareTestSessionCache();
    document.cookie = 'logged_in=1; Path=/';
    const failure = new Error('temporary read failure');
    vi.mocked(TestBed.inject(UserService).restoreWebdb).mockRejectedValueOnce(failure);
    const decide = vi.spyOn(TestBed.inject(SessionStartupService), 'decideDatabase');
    await expect(svc.restoreSession()).rejects.toBe(failure);
    expect(decide).not.toHaveBeenCalled();
    expect(document.cookie).toContain('logged_in=1');
  });

  it.each(['login', 'logout'] as const)(
    'does not recover an old restore after %s takes ownership',
    async (action) => {
      await prepareTestSessionCache();
      document.cookie = 'logged_in=1; Path=/';
      let fail!: (error: Error) => void;
      vi.mocked(TestBed.inject(UserService).restoreWebdb).mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      const restoring = svc.restoreSession();
      await vi.waitFor(() =>
        expect(TestBed.inject(UserService).restoreWebdb).toHaveBeenCalledOnce(),
      );
      const next =
        action === 'login'
          ? firstValueFrom(svc.login({ account: 'next', password: 'pw' }))
          : svc.clearToken();
      await Promise.resolve();
      fail(new Error('old cache read failed'));
      await restoring;
      if (action === 'login') {
        const req = await vi.waitFor(() =>
          httpMock.expectOne((r) => /auth\/login$/.test(r.url)),
        );
        document.cookie = 'logged_in=1; Path=/';
        req.flush({
          code: 0,
          data: {
            session_token: 'next-token',
            account: { userId: 1, account: 'alice', namespaceId: 0 },
          },
        });
      }
      await next;
      expect(svc.isLoggedIn()).toBe(action === 'login');
      expect(TestBed.inject(BROWSER_SESSION)!.currentSession !== null).toBe(
        action === 'login',
      );
    },
  );

  it('revokeSession(id) sends { id } (by row id, not jti)', () => {
    svc.revokeSession(42).subscribe();
    const req = httpMock.expectOne((r) =>
      /\/auth\/revoke-session$/.test(r.url),
    );
    expect(req.request.body.id).toBe(42);
    req.flush({ code: 0, message: 'ok' });
  });

  it('preserves notifications and pending taps when restoring an existing session', async () => {
    await prepareTestSessionCache();
    document.cookie = 'logged_in=1; Path=/';
    await svc.restoreSession();
    expect(TestBed.inject(UserService).restoreWebdb).toHaveBeenCalledTimes(1);
    expect(closeNotification).not.toHaveBeenCalled();
    expect(svc.isLoggedIn()).toBe(true);
  });

  it('finishes fresh-login notification cleanup before publishing admission', async () => {
    let finish!: () => void;
    const getNotifications = vi.fn<ServiceWorkerRegistration['getNotifications']>()
      .mockImplementation(() => new Promise((resolve) => {
        finish = () => resolve([notificationDouble('soms-thread-7', closeNotification)]);
      }));
    vi.mocked(navigator.serviceWorker.getRegistration).mockResolvedValue(
      registrationDouble({ getNotifications }),
    );
    const login = firstValueFrom(svc.login({ account: 'alice', password: 'pw' }));
    const request = await vi.waitFor(() =>
      httpMock.expectOne((r) => /auth\/login$/.test(r.url)),
    );
    request.flush({ code: 0, data: {
      session_token: 'token',
      account: { userId: 1, account: 'alice', namespaceId: 0 },
    } });
    await vi.waitFor(() => expect(getNotifications).toHaveBeenCalledOnce());
    expect(svc.isLoggedIn()).toBe(false);
    expect(closeNotification).not.toHaveBeenCalled();
    expect(TestBed.inject(PushService).onLogin).not.toHaveBeenCalled();
    finish();
    await login;
    expect(svc.isLoggedIn()).toBe(true);
    expect(getNotifications).toHaveBeenCalledOnce();
    expect(closeNotification).toHaveBeenCalledOnce();
  });

  it('clears notifications when explicitly clearing the session', async () => {
    document.cookie = 'logged_in=1; Path=/';
    await svc.clearToken();
    expect(closeNotification).toHaveBeenCalledTimes(1);
    expect(svc.isLoggedIn()).toBe(false);
  });
});
