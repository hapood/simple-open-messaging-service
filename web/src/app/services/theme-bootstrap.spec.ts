import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreferenceStorage } from './preference-storage';
import { initialThemeMode, prepareSystemTheme } from './theme-bootstrap';

describe('system-theme first paint', () => {
  let get: ReturnType<typeof vi.spyOn>;
  let setSystemBarTheme: (dark: boolean) => void;
  let meta: HTMLMetaElement;

  beforeEach(() => {
    get = vi.spyOn(PreferenceStorage.prototype, 'get');
    document.documentElement.setAttribute('data-theme-pending', '');
    setSystemBarTheme = vi.fn<(dark: boolean) => void>();
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  });

  afterEach(() => {
    meta.remove();
    document.documentElement.removeAttribute('data-theme-pending');
    vi.restoreAllMocks();
  });

  it.each([
    [true, 'dark', '#11161b'],
    [false, 'light', '#f3f3f1'],
  ])(
    'follows system dark=%s without reading stored preferences',
    (dark, theme, color) => {
      vi.spyOn(window, 'matchMedia').mockReturnValue({
        matches: dark,
      } as MediaQueryList);
      prepareSystemTheme({ setSystemBarTheme });
      expect(get).not.toHaveBeenCalled();
      expect(initialThemeMode()).toBe('system');
      expect(document.documentElement.getAttribute('data-theme')).toBe(theme);
      expect(meta.getAttribute('content')).toBe(color);
      expect(setSystemBarTheme).toHaveBeenCalledExactlyOnceWith(dark);
      expect(document.documentElement.hasAttribute('data-theme-pending')).toBe(
        false,
      );
    },
  );
});
