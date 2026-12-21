import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserPreferenceStorage } from './preference-storage';
import { ThemeService } from './theme.service';
import {
  PLATFORM,
  type PlatformBridge,
  type PlatformLaunch,
} from './platform-bridge';
import { bootstrapPlatform } from './platform/platform.factory';

describe('ThemeService startup handoff', () => {
  const report = vi.fn<PlatformLaunch['report']>();
  beforeEach(() => {
    report.mockReset().mockResolvedValue();
    const platform: PlatformBridge = new Proxy(bootstrapPlatform(), {
      get(target, property, receiver) {
        if (property === 'launch') return { report } satisfies PlatformLaunch;
        return Reflect.get(target, property, receiver);
      },
    });
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: PLATFORM, useValue: platform },
      ],
    });
    vi.spyOn(BrowserPreferenceStorage.prototype, 'close').mockResolvedValue();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('reports the initial system theme and later user selection through the injected capability', () => {
    const get = vi.spyOn(BrowserPreferenceStorage.prototype, 'get');
    const set = vi
      .spyOn(BrowserPreferenceStorage.prototype, 'set')
      .mockResolvedValue();
    const service = TestBed.inject(ThemeService);
    TestBed.flushEffects();
    expect(service.mode()).toBe('system');
    expect(report).toHaveBeenCalledExactlyOnceWith({
      kind: 'theme',
      mode: 'system',
    });
    expect(get).not.toHaveBeenCalled();
    service.setMode('dark');
    TestBed.flushEffects();
    expect(service.effective()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(report).toHaveBeenLastCalledWith({ kind: 'theme', mode: 'dark' });
    expect(set).toHaveBeenCalledExactlyOnceWith('theme', 'dark');
  });

  it('still applies the web theme when the injected launch reporter rejects', async () => {
    report.mockRejectedValue(new Error('native unavailable'));
    vi.spyOn(BrowserPreferenceStorage.prototype, 'set').mockResolvedValue();
    const service = TestBed.inject(ThemeService);
    service.setMode('light');
    TestBed.flushEffects();
    await Promise.resolve();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(report).toHaveBeenCalledExactlyOnceWith({
      kind: 'theme',
      mode: 'light',
    });
  });
});
