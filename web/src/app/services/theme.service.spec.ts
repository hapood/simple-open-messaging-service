import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreferenceStore } from './preference-store.service';
import { ThemeService } from './theme.service';
import { PLATFORM, type PlatformBridge } from './platform-bridge';
import { bootstrapPlatform } from './platform/platform.factory';

describe('ThemeService startup handoff', () => {
  const setSystemBarTheme = vi.fn<(dark: boolean) => void>();
  let get: ReturnType<typeof vi.fn>;
  let set: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setSystemBarTheme.mockReset();
    get = vi.fn().mockResolvedValue(undefined);
    set = vi.fn().mockResolvedValue(undefined);
    const base = bootstrapPlatform();
    const platform: PlatformBridge = new Proxy(base, {
      get(target, property, receiver) {
        if (property === 'shell') {
          return new Proxy(base.shell, {
            get(shellTarget, shellProp, shellReceiver) {
              if (shellProp === 'setSystemBarTheme') return setSystemBarTheme;
              return Reflect.get(shellTarget, shellProp, shellReceiver);
            },
          });
        }
        return Reflect.get(target, property, receiver);
      },
    });
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: PLATFORM, useValue: platform },
        { provide: PreferenceStore, useValue: { get, set } },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('starts on the system theme and asynchronously restores stored database preference', async () => {
    let resolveStored!: (value: unknown) => void;
    get.mockReturnValue(
      new Promise((resolve) => {
        resolveStored = resolve;
      }),
    );
    const service = TestBed.inject(ThemeService);
    TestBed.flushEffects();
    expect(service.mode()).toBe('system');
    expect(get).toHaveBeenCalledExactlyOnceWith('theme');

    resolveStored('dark');
    await Promise.resolve();
    TestBed.flushEffects();
    expect(service.mode()).toBe('dark');
    expect(service.effective()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(setSystemBarTheme).toHaveBeenLastCalledWith(true);

    service.setMode('light');
    TestBed.flushEffects();
    expect(service.effective()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(set).toHaveBeenCalledExactlyOnceWith('theme', 'light');
  });

  it('does not let a late database read overwrite an explicit user selection', async () => {
    let resolveStored!: (value: unknown) => void;
    get.mockReturnValue(
      new Promise((resolve) => {
        resolveStored = resolve;
      }),
    );
    const service = TestBed.inject(ThemeService);
    service.setMode('light');
    TestBed.flushEffects();

    resolveStored('dark');
    await Promise.resolve();
    TestBed.flushEffects();
    expect(service.mode()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });
});
