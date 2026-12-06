import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreferenceStorage } from './preference-storage';
import { initialThemeMode, prepareSystemTheme } from './theme-bootstrap';

describe('system-theme first paint', () => {
  const originalShell = window.SomsShell;
  const originalTauri = window.__TAURI__;
  const originalInternals = window.__TAURI_INTERNALS__;
  const originalUa = navigator.userAgent;
  let get: ReturnType<typeof vi.spyOn>;
  let setSystemBarTheme: (dark: boolean) => void;
  let meta: HTMLMetaElement;

  beforeEach(() => {
    get = vi.spyOn(PreferenceStorage.prototype, 'get');
    document.documentElement.setAttribute('data-theme-pending', '');
    setSystemBarTheme = vi.fn<(dark: boolean) => void>();
    window.__TAURI__ = { core: { invoke: vi.fn() } };
    window.__TAURI_INTERNALS__ = {};
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 14)',
      configurable: true,
    });
    window.SomsShell = {
      getSafeInsets: () => '{}',
      setSystemBarTheme,
    };
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  });

  afterEach(() => {
    window.SomsShell = originalShell;
    window.__TAURI__ = originalTauri;
    window.__TAURI_INTERNALS__ = originalInternals;
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUa,
      configurable: true,
    });
    meta.remove();
    document.documentElement.removeAttribute('data-theme-pending');
    vi.restoreAllMocks();
  });

  it.each([
    [true, 'dark', '#11161b'],
    [false, 'light', '#f3f3f1'],
  ])('follows system dark=%s without reading stored preferences', (dark, theme, color) => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: dark } as MediaQueryList);
    prepareSystemTheme();
    expect(get).not.toHaveBeenCalled();
    expect(initialThemeMode()).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBe(theme);
    expect(meta.getAttribute('content')).toBe(color);
    expect(setSystemBarTheme).toHaveBeenCalledExactlyOnceWith(dark);
    expect(document.documentElement.hasAttribute('data-theme-pending')).toBe(false);
  });
});
