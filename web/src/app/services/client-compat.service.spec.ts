import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { provideZonelessChangeDetection } from '@angular/core';
import { ClientCompatService } from './client-compat.service';
import type { ClientCompatStatus } from './platform/origin';
import { PLATFORM, type PlatformBridge } from './platform-bridge';
import { NativeOrigin } from './platform/origin-runtime';

describe('ClientCompatService', () => {
  let svc: ClientCompatService;
  const invokeSpy =
    vi.fn<
      (command: string, args?: Record<string, unknown>) => Promise<unknown>
    >();
  let origin: NativeOrigin;
  const ORIGIN = 'https://server.example';

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    const w = window;
    w.__TAURI_INTERNALS__ = {};
    invokeSpy.mockReset();
    w.__TAURI__ = nativeTauriFixture({ core: { invoke: invokeSpy } });
    origin = new NativeOrigin();
    origin.syncApiOriginSignal(ORIGIN);
    const base = TestBed.inject(PLATFORM);
    const platform: PlatformBridge = new Proxy(base, {
      get(target, key) {
        return key === 'origin' ? origin : Reflect.get(target, key);
      },
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM, useValue: platform }],
    });
    svc = TestBed.inject(ClientCompatService);
  });

  afterEach(() => {
    const w = window;
    delete w.__TAURI__;
    delete w.__TAURI_INTERNALS__;
    TestBed.resetTestingModule();
  });

  it('fetches server information using the active origin without downloading assets', async () => {
    const status: ClientCompatStatus = {
      serverVersion: '0.1.0',
      incompatible: false,
    };
    invokeSpy.mockImplementation((command: string) =>
      Promise.resolve(command === 'get_active_api_origin' ? ORIGIN : status),
    );
    await svc.check();
    expect(invokeSpy).toHaveBeenCalledWith('init_compat_status', {
      origin: ORIGIN,
    });
    expect(svc.status()).toEqual(status);
    expect(svc.probedOrigin()).toBe(ORIGIN);
    expect(invokeSpy).toHaveBeenCalledTimes(2);
  });

  it('does nothing outside Tauri or without a configured origin', async () => {
    delete window.__TAURI_INTERNALS__;
    await svc.check();
    window.__TAURI_INTERNALS__ = {};
    origin.syncApiOriginSignal('');
    await svc.check();
    expect(invokeSpy).not.toHaveBeenCalled();
  });

  it('keeps the captured capability across an asynchronous active-origin read', async () => {
    let complete!: (value: string) => void;
    const active = vi.spyOn(origin, 'getActiveApiOrigin').mockReturnValue(
      new Promise<string>((resolve) => {
        complete = resolve;
      }),
    );
    const status = { serverVersion: '0.2.0', incompatible: false };
    const check = vi
      .spyOn(origin, 'checkClientCompat')
      .mockResolvedValue(status);
    const pending = svc.check();
    expect(active).toHaveBeenCalledOnce();
    delete window.__TAURI_INTERNALS__;
    complete('https://lan.example');
    await pending;
    expect(check).toHaveBeenCalledExactlyOnceWith('https://lan.example');
    expect(svc.probedOrigin()).toBe('https://lan.example');
  });

  it('preserves the previous status on network errors', async () => {
    const prior = { serverVersion: '0.1.0', incompatible: false };
    svc.status.set(prior);
    invokeSpy.mockRejectedValue(new Error('offline'));
    await svc.check();
    expect(svc.status()).toEqual(prior);
  });
});
