import type { PlatformLaunch, PlatformShell } from './platform-bridge';

/** The interactive startup surface can replace the host cover, even with routing gated. */
export async function notifyLaunchReady(launch: PlatformLaunch): Promise<void> {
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
  whenStable: (() => Promise<unknown>) | null,
  frame: (callback: FrameRequestCallback) => number = requestAnimationFrame,
): Promise<void> {
  if (whenStable) await whenStable();
  await new Promise<void>((resolve) => frame(() => frame(() => resolve())));
}
