import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from '../platform/internal/native-ipc.test-helper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM, type PlatformBridge } from '../platform-bridge';
import { UnsupportedCapabilityError } from '../platform/unsupported-capability-error';
import { APPLICATION_HOST } from './application-host';

describe('application host capability', () => {
  const savedInternals = window.__TAURI_INTERNALS__;
  const savedUserAgent = navigator.userAgent;
  const savedTauri = window.__TAURI__;
  beforeEach(() => {
    TestBed.resetTestingModule();
    delete window.__TAURI_INTERNALS__;
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    window.__TAURI_INTERNALS__ = savedInternals;
    window.__TAURI__ = savedTauri;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: savedUserAgent,
    });
  });

  it('delegates to an explicitly supplied platform instead of independently detecting the host', async () => {
    const base = TestBed.inject(PLATFORM);
    const background = vi.fn<() => Promise<void>>().mockResolvedValue();
    const application = { background };
    const platform: PlatformBridge = new Proxy(base, {
      get(target, key) {
        return key === 'application' ? application : Reflect.get(target, key);
      },
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM, useValue: platform }],
    });
    await TestBed.inject(APPLICATION_HOST).background();
    expect(background).toHaveBeenCalledExactlyOnceWith();
  });

  it('keeps browser unsupported and native explicitly unimplemented through the live proxy', async () => {
    const invoke = vi.fn(async () => undefined);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const application = TestBed.inject(APPLICATION_HOST);
    await expect(application.background()).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
    window.__TAURI_INTERNALS__ = {};
    for (const userAgent of ['Desktop', 'Android WebView']) {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: userAgent,
      });
      await expect(application.background()).rejects.toThrow(
        'TODO: connect Rust application background capability',
      );
    }
    delete window.__TAURI_INTERNALS__;
    await expect(application.background()).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
    expect(invoke).not.toHaveBeenCalled();
  });
});
