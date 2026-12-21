import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './internal/native-ipc.test-helper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM } from '../platform-bridge';
import { BrowserOrigin, NativeOrigin } from './origin-runtime';
import type { PlatformOrigin } from './origin';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('platform origin authority', () => {
  const savedInternals = window.__TAURI_INTERNALS__;
  const savedTauri = window.__TAURI__;
  const savedStore = window.SomsSecureStore;
  const savedUserAgent = navigator.userAgent;
  const invoke =
    vi.fn<
      (command: string, args?: Record<string, unknown>) => Promise<unknown>
    >();

  beforeEach(() => {
    TestBed.resetTestingModule();
    invoke.mockReset();
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    delete window.__TAURI_INTERNALS__;
    delete window.SomsSecureStore;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    window.__TAURI_INTERNALS__ = savedInternals;
    window.__TAURI__ = savedTauri;
    window.SomsSecureStore = savedStore;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: savedUserAgent,
    });
    vi.restoreAllMocks();
  });

  it('keeps browser state same-origin and rejects native configuration writes', async () => {
    window.SomsSecureStore = {
      getApiOrigin: () => 'https://native.example',
      getApiOriginSecondary: () => 'https://lan.example',
      recordServerOrigins: vi.fn(),
    };
    const origin: PlatformOrigin = new BrowserOrigin();
    expect(origin.apiOrigin()).toBe('');
    expect(origin.apiOriginSecondary()).toBeNull();
    expect(origin.apiOriginIsEmpty()).toBe(true);
    expect(await origin.isConfigured()).toBe(true);
    await origin.restoreConfiguredOrigin();
    expect(await origin.getActiveApiOrigin()).toBe('');
    expect(await origin.getOriginMode()).toBe('primary');
    expect(await origin.pickLoginOrigin()).toBe('');
    expect(() => origin.syncApiOriginSignal('https://other')).toThrow(
      UnsupportedCapabilityError,
    );
    expect(() =>
      origin.syncServerOrigins('https://other', null, 'https://other'),
    ).toThrow(UnsupportedCapabilityError);
    await expect(origin.beginServerSetup()).rejects.toThrow(
      UnsupportedCapabilityError,
    );
    await expect(
      origin.checkServerSetup('setup-1', 'https://other'),
    ).rejects.toThrow(UnsupportedCapabilityError);
    await expect(origin.commitServerSetup('setup-1', true)).rejects.toThrow(
      UnsupportedCapabilityError,
    );
    await expect(origin.cancelServerSetup('setup-1')).rejects.toThrow(
      UnsupportedCapabilityError,
    );
    await expect(origin.checkClientCompat('https://other')).rejects.toThrow(
      UnsupportedCapabilityError,
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it('seeds native display state from the installed store without picking or writing', () => {
    const record = vi.fn();
    window.SomsSecureStore = {
      getApiOrigin: () => ' https://primary.example/// ',
      getApiOriginSecondary: () => ' https://lan.example/ ',
      recordServerOrigins: record,
    };
    const origin = new NativeOrigin();
    expect(origin.apiOrigin()).toBe('https://primary.example');
    expect(origin.apiOriginSecondary()).toBe('https://lan.example');
    expect(origin.apiOriginIsEmpty()).toBe(false);
    expect('set' in origin.apiOrigin).toBe(false);
    expect(record).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('restores desktop display state separately from the authoritative configuration query', async () => {
    const origin = new NativeOrigin();
    invoke.mockImplementation(async (command) => {
      if (command === 'is_origin_configured') return true;
      if (command === 'get_api_origin') return ' https://primary.example/ ';
      throw new Error(`unexpected ${command}`);
    });
    expect(origin.apiOrigin()).toBe('');
    expect(await origin.isConfigured()).toBe(true);
    expect(origin.apiOrigin()).toBe('');
    await origin.restoreConfiguredOrigin();
    expect(origin.apiOrigin()).toBe('https://primary.example');
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      'is_origin_configured',
      'get_api_origin',
    ]);
  });

  it('reads Rust active origin and mode without overwriting stable configuration', async () => {
    const origin = new NativeOrigin();
    origin.syncServerOrigins(
      'https://primary',
      'https://lan',
      'https://primary',
    );
    invoke.mockImplementation(async (command) => {
      if (command === 'get_active_api_origin') return ' https://lan/ ';
      if (command === 'get_origin_mode') return 'secondary';
      throw new Error(`unexpected ${command}`);
    });
    expect(await origin.getActiveApiOrigin()).toBe('https://lan');
    expect(await origin.getOriginMode()).toBe('secondary');
    expect(origin.apiOrigin()).toBe('https://primary');
    expect(origin.apiOriginSecondary()).toBe('https://lan');
  });

  it('reuses login selection, resets it on force/commit, and never publishes the chosen endpoint', async () => {
    const origin = new NativeOrigin();
    origin.syncApiOriginSignal('https://primary');
    invoke.mockResolvedValue('https://lan');
    const first = origin.pickLoginOrigin();
    expect(origin.pickLoginOrigin()).toBe(first);
    expect(await first).toBe('https://lan');
    expect(origin.pickLoginOrigin()).toBe(first);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'init_pick_origin',
      undefined,
    );
    expect(origin.apiOrigin()).toBe('https://primary');
    await origin.pickLoginOrigin(true);
    expect(invoke).toHaveBeenCalledTimes(2);
    origin.syncServerOrigins('https://next', null, 'https://next');
    await origin.pickLoginOrigin();
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('allows retry after failure but a retired rejection cannot evict a newer pick', async () => {
    const origin = new NativeOrigin();
    invoke
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('https://primary');
    await expect(origin.pickLoginOrigin()).rejects.toThrow('offline');
    await expect(origin.pickLoginOrigin()).resolves.toBe('https://primary');
    const old = deferred<string>();
    const next = deferred<string>();
    invoke.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const oldPick = origin.pickLoginOrigin(true);
    const failure = expect(oldPick).rejects.toThrow('retired');
    const nextPick = origin.pickLoginOrigin(true);
    old.reject(new Error('retired'));
    await failure;
    expect(origin.pickLoginOrigin()).toBe(nextPick);
    next.resolve('https://next');
    await expect(nextPick).resolves.toBe('https://next');
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it('selects through the live PLATFORM while captured origin operations retain their owner', async () => {
    const platform = TestBed.inject(PLATFORM);
    const browser = platform.origin;
    window.__TAURI_INTERNALS__ = {};
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Desktop',
    });
    const native = platform.origin;
    expect(native).not.toBe(browser);
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Android WebView',
    });
    expect(platform.origin).toBe(native);
    delete window.__TAURI_INTERNALS__;
    expect(platform.origin).toBe(browser);
    invoke.mockResolvedValue('https://active');
    expect(await native.getActiveApiOrigin()).toBe('https://active');
    expect(await browser.getActiveApiOrigin()).toBe('');
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'get_active_api_origin',
      undefined,
    );
  });
});
