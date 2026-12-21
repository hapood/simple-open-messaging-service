import { setSystemBarTheme } from './native-launch';
import type { PlatformShell } from './platform-bridge';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';

export type ThemeMode = 'system' | 'light' | 'dark';
export type EffectiveTheme = 'light' | 'dark';

export const META_THEME_COLOR: Record<EffectiveTheme, string> = {
  light: '#f3f3f1',
  dark: '#11161b',
};

export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function resolveTheme(
  mode: ThemeMode,
  systemDark: boolean,
): EffectiveTheme {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
}

/** The first paint follows the operating system. Stored preferences are not consulted. */
export function initialThemeMode(): ThemeMode {
  return 'system';
}

export function prepareSystemTheme(
  shell: Pick<PlatformShell, 'setSystemBarTheme'>,
): void {
  const theme = resolveTheme(
    'system',
    !!window.matchMedia?.('(prefers-color-scheme: dark)').matches,
  );
  document.documentElement.setAttribute('data-theme', theme);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', META_THEME_COLOR[theme]);
  try {
    setSystemBarTheme(shell, theme === 'dark');
  } catch (error) {
    if (!(error instanceof UnsupportedCapabilityError)) throw error;
  }
  document.documentElement.removeAttribute('data-theme-pending');
}
