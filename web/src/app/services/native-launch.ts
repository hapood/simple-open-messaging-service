import { isAndroidNative, isTauri, tauriInvoke } from './runtime';

declare global {
  interface Window {
    /** Desktop launch-window identity installed by Rust before any page script executes. */
    __SOMS_LAUNCH_GENERATION__?: string;
  }
}

type LaunchStage = 'session' | 'config' | 'interface';
export type LaunchThemeMode = 'system' | 'light' | 'dark';
type LaunchUpdate =
  | { kind: 'stage'; stage: LaunchStage }
  | { kind: 'theme'; mode: LaunchThemeMode }
  | { kind: 'ready' }
  | { kind: 'failed' };

export function hasNativeLaunch(): boolean {
  return isTauri() && (isAndroidNative() || !!window.__SOMS_LAUNCH_GENERATION__);
}

async function report(update: LaunchUpdate): Promise<void> {
  if (!isTauri()) return;
  // Android's Activity adapter has no desktop launch-window identity.
  if (isAndroidNative()) {
    await tauriInvoke('launch_update', { update });
    return;
  }
  const generation = window.__SOMS_LAUNCH_GENERATION__;
  if (!generation) return;
  await tauriInvoke('launch_update', { generation, update });
}

export function setLaunchStage(stage: LaunchStage): void {
  void report({ kind: 'stage', stage }).catch(() => {});
}

export async function setLaunchTheme(mode: LaunchThemeMode): Promise<void> {
  // Theme presentation must not prevent application bootstrap if a native adapter fails.
  await report({ kind: 'theme', mode }).catch(() => {});
}

export function setSystemBarTheme(dark: boolean): void {
  if (!isAndroidNative()) {
    console.warn('[native-launch] setSystemBarTheme is a no-op on this platform');
    return;
  }
  window.SomsShell!.setSystemBarTheme(dark);
}

export async function finishNativeLaunch(): Promise<void> {
  await report({ kind: 'ready' });
}

export function failNativeLaunch(error: unknown): void {
  console.error('[bootstrap] failed', error);
  void report({ kind: 'failed' }).catch(() => {});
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
