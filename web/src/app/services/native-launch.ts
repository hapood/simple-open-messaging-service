import type {
  LaunchThemeMode,
  PlatformLaunch,
  PlatformShell,
} from './platform-bridge';
export type { LaunchThemeMode } from './platform-bridge';

export async function setLaunchTheme(
  launch: PlatformLaunch,
  mode: LaunchThemeMode,
): Promise<void> {
  try {
    await launch.report({ kind: 'theme', mode });
  } catch {
    // Theme presentation must not prevent application bootstrap if a native adapter fails.
  }
}

/** Local configuration is applied. Native removes its static cover; web motion starts afterwards. */
export async function notifyNativeLaunchReady(
  launch: PlatformLaunch,
): Promise<void> {
  try {
    await launch.report({ kind: 'ready' });
  } catch {
    // Preserve the startup policy: an optional native report cannot block web readiness.
  }
}

export function setSystemBarTheme(
  shell: Pick<PlatformShell, 'setSystemBarTheme'>,
  dark: boolean,
): void {
  shell.setSystemBarTheme(dark);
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
