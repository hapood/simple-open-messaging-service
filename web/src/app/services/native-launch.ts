import { isAndroidNative, isTauri, tauriInvoke } from './runtime';

export type LaunchThemeMode = 'system' | 'light' | 'dark';
type LaunchUpdate =
  | { kind: 'theme'; mode: LaunchThemeMode }
  | { kind: 'ready' };

async function report(update: LaunchUpdate): Promise<void> {
  if (!isTauri()) return;
  // Native code associates the calling WebView with its initialization lifetime.
  await tauriInvoke('launch_update', { update });
}

export async function setLaunchTheme(mode: LaunchThemeMode): Promise<void> {
  // Theme presentation must not prevent application bootstrap if a native adapter fails.
  await report({ kind: 'theme', mode }).catch(() => {});
}

/** Local configuration is applied. Native removes its static cover; web motion starts afterwards. */
export async function notifyNativeLaunchReady(): Promise<void> {
  await report({ kind: 'ready' }).catch(() => {});
}

export function setSystemBarTheme(dark: boolean): void {
  if (!isAndroidNative()) {
    console.warn('[native-launch] setSystemBarTheme is a no-op on this platform');
    return;
  }
  window.SomsShell!.setSystemBarTheme(dark);
}

export function failNativeLaunch(error: unknown): void {
  console.error('[bootstrap] failed', error);
  // Web bootstrap failure belongs to the web startup surface, not native initialization.
}

/** Yield two rendering opportunities after the routed DOM has settled. CPU load delays readiness
 * rather than allowing a wall-clock timer to uncover an unfinished page. */
export async function waitForLaunchPaint(
  whenStable: () => Promise<unknown>,
  frame: (callback: FrameRequestCallback) => number = requestAnimationFrame,
): Promise<void> {
  await whenStable();
  await new Promise<void>((resolve) => frame(() => frame(() => resolve())));
}
