import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController,
} from '@angular/common/http/testing';
import { vi } from 'vitest';
import {
  PushRegistrationService,
  type PushRegistration,
} from './push-registration.service';
import type { AppStateKeyValueStorage } from './app-state-storage';
import { APP_STATE_STORAGE } from './app-state-storage.provider';
import { SessionLifecycleService } from './session-lifecycle.service';
import { PLATFORM, type PlatformBridge } from './platform-bridge';
import { BrowserSessionService } from './platform/browser-session.service';
import { STATE_FEED_WORKER_FACTORY } from './platform/browser-storage-worker.provider';

describe('Shared push registration recovery', () => {
  let service: PushRegistrationService;
  let http: HttpTestingController;
  let local: PushRegistration | null;
  let create: ReturnType<
    typeof vi.fn<(replace: boolean) => Promise<PushRegistration | null>>
  >;
  /** The `app_state` records the checkpoint is written to. */
  let storage: Map<string, unknown>;
  const settle = async () => {
    for (let i = 0; i < 25; i++) await Promise.resolve();
  };
  const hello = (rev: number, sessionId = 5) =>
    service.onEvent('HELLO', { sessionId, pushSubscriptionRev: rev });
  const success = (rev: number, sessionId = 5) => ({
    code: 0,
    data: { sessionId, pushSubscriptionRev: rev, registered: true },
  });
  const pending = () =>
    http.expectOne((request) => request.url.endsWith('/devices/register'));
  /** The checkpoint is keyed by the server it is registered with. */
  let checkpoint: string;

  beforeEach(() => {
    // These tests cover registration recovery, not cross-tab lock scheduling.
    // Run the lock adapter inline so fake-timer retries remain deterministic.
    vi.spyOn(navigator.locks, 'request').mockImplementation(
      async (name, optionsOrCallback, callback) =>
        (
          callback ??
          (typeof optionsOrCallback === 'function'
            ? optionsOrCallback
            : () => {
                throw new Error('Lock callback is required');
              })
        )({
          name,
          mode: 'exclusive',
        }),
    );
    storage = new Map();
    const appState: AppStateKeyValueStorage = {
      async get<T>(key: string): Promise<T | undefined> {
        return storage.get(key) as T | undefined;
      },
      async set<T>(key: string, value: T): Promise<void> {
        storage.set(key, value);
      },
      async remove(key: string): Promise<void> {
        storage.delete(key);
      },
    };
    local = { platform: 'WEB', token: 'old', p256dh: 'key', auth: 'auth' };
    create = vi.fn(
      async (_replace: boolean) =>
        (local = {
          platform: 'WEB',
          token: 'new',
          p256dh: 'key',
          auth: 'auth',
        }),
    );
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: APP_STATE_STORAGE, useValue: appState },
      ],
    });
    checkpoint = `pushRegistration:${TestBed.inject(PLATFORM).origin.apiOrigin()}/api/v1`;
    service = TestBed.inject(PushRegistrationService);
    http = TestBed.inject(HttpTestingController);
    service.setAdapter({ read: async () => local, create });
  });
  afterEach(() => {
    TestBed.inject(SessionLifecycleService).invalidateSession();
    try {
      http.verify();
    } finally {
      vi.useRealTimers();
      TestBed.resetTestingModule();
    }
  });

  it('initial revision 1 registers an existing subscription without replacing it', async () => {
    hello(1);
    await settle();
    const request = pending();
    expect(request.request.body).toMatchObject({
      sessionId: 5,
      pushSubscriptionRev: 1,
      token: 'old',
    });
    request.flush(success(1));
    await settle();
    hello(1);
    await settle();
    expect(create).not.toHaveBeenCalled();
    http.expectNone((request) => request.url.endsWith('/devices/register'));
  });

  it('coalesces duplicate invalidations and retries upload without replacing twice', async () => {
    vi.useFakeTimers();
    hello(2);
    hello(2);
    await settle();
    const request = pending();
    expect(request.request.body.token).toBe('new');
    request.flush('unavailable', { status: 503, statusText: 'Unavailable' });
    await settle();
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    pending().flush(success(2));
    await settle();
    expect(create).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('ignores an older revision and another session notification', async () => {
    hello(3);
    await settle();
    pending().flush(success(3));
    await settle();
    service.onEvent('PUSH_SUBSCRIPTION_CHANGED', {
      sessionId: 5,
      pushSubscriptionRev: 2,
    });
    service.onEvent('PUSH_SUBSCRIPTION_CHANGED', {
      sessionId: 6,
      pushSubscriptionRev: 4,
    });
    await settle();
    http.expectNone((request) => request.url.endsWith('/devices/register'));
  });

  it('reconciles a server revision that advanced while registering', async () => {
    hello(1);
    await settle();
    pending().flush({
      code: 0,
      data: { sessionId: 5, pushSubscriptionRev: 2, registered: false },
    });
    await settle();
    expect(create).toHaveBeenCalledExactlyOnceWith(true);
    pending().flush(success(2));
    await settle();
  });

  it('does not let a late registration response acknowledge a new session', async () => {
    hello(1);
    await settle();
    const old = pending();
    TestBed.inject(SessionLifecycleService).invalidateSession();
    hello(1, 6);
    old.flush(success(1));
    await settle();
    const next = pending();
    expect(next.request.body.sessionId).toBe(6);
    next.flush(success(1, 6));
    await settle();
  });

  it('reuses the prepared token after coordinator reload at a recovery revision', async () => {
    storage.set(checkpoint, {
      sessionId: 5,
      rev: 2,
      phase: 'prepared',
      token: 'old',
    });
    hello(2);
    await settle();
    pending().flush(success(2));
    await settle();
    expect(create).not.toHaveBeenCalled();
    // The checkpoint stays under its server-scoped `app_state` key.
    expect(storage.get(checkpoint)).toEqual({
      sessionId: 5,
      rev: 2,
      phase: 'prepared',
      token: 'old',
    });
  });

  it('does not mistake a denied recovery attempt for a prepared subscription', async () => {
    local = null;
    create.mockResolvedValueOnce(null);
    hello(2);
    await settle();
    expect(storage.size).toBe(0);
    local = { platform: 'WEB', token: 'old', p256dh: 'key', auth: 'auth' };
    service.refresh();
    await settle();
    expect(create).toHaveBeenLastCalledWith(true);
    pending().flush(success(2));
    await settle();
    expect(storage.get(checkpoint)).toEqual({
      sessionId: 5,
      rev: 2,
      phase: 'prepared',
      token: 'new',
    });
  });

  it('uses the same protocol for Android automatic token rotation', async () => {
    local = { platform: 'ANDROID', token: 'android-1' };
    hello(1);
    await settle();
    pending().flush(success(1));
    await settle();
    local = { platform: 'ANDROID', token: 'android-2' };
    service.refresh();
    await settle();
    const request = pending();
    expect(request.request.body).toMatchObject({
      platform: 'ANDROID',
      token: 'android-2',
      pushSubscriptionRev: 1,
    });
    request.flush(success(1));
    await settle();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('native push registration checkpoint composition', () => {
  const originalTauri = window.__TAURI__;
  let http: HttpTestingController;

  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
      window.__TAURI__ = originalTauri;
    }
  });

  it.each(['desktop', 'android'] as const)(
    'uses the selected %s key/value adapter without browser lifecycle storage',
    async (kind) => {
      const host: Pick<PlatformBridge, 'kind'> & {
        origin: Pick<PlatformBridge['origin'], 'apiOrigin'>;
      } = { kind, origin: { apiOrigin: signal('https://chat.test') } };
      const forbidden = vi.fn(() => {
        throw new Error('Unexpected browser authority');
      });
      const invoke = vi.fn().mockResolvedValue(null);
      window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
      const open = vi.spyOn(indexedDB, 'open');
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: PLATFORM, useValue: host },
          { provide: BrowserSessionService, useFactory: forbidden },
          { provide: STATE_FEED_WORKER_FACTORY, useFactory: forbidden },
        ],
      });
      http = TestBed.inject(HttpTestingController);
      const service = TestBed.inject(PushRegistrationService);
      const create =
        vi.fn<(replace: boolean) => Promise<PushRegistration | null>>();
      service.setAdapter({
        read: async () => ({ platform: 'ANDROID', token: 'native-token' }),
        create,
      });
      service.onEvent('HELLO', { sessionId: 5, pushSubscriptionRev: 1 });
      const request = await vi.waitFor(() =>
        http.expectOne((request) => request.url.endsWith('/devices/register')),
      );
      expect(request.request.body).toMatchObject({
        sessionId: 5,
        pushSubscriptionRev: 1,
        token: 'native-token',
      });
      request.flush({
        code: 0,
        data: { sessionId: 5, pushSubscriptionRev: 1, registered: true },
      });
      const key = 'pushRegistration:https://chat.test/api/v1';
      expect(invoke.mock.calls).toEqual([
        ['native_db_get_app_state', { key }],
        [
          'native_db_put_app_state',
          {
            key,
            value: {
              sessionId: 5,
              rev: 1,
              phase: 'prepared',
              token: 'native-token',
            },
          },
        ],
      ]);
      TestBed.inject(SessionLifecycleService).invalidateSession();
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith('native_db_delete_app_state', {
          key,
        }),
      );
      expect(create).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(forbidden).not.toHaveBeenCalled();
    },
  );
});
